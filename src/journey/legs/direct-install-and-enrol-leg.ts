import { CabinetHivesPage } from '../drivers/cabinet-hives-page.js'
import { EngineConsolePage } from '../drivers/engine-console-page.js'
import type { IJourneyBrowser } from '../drivers/journey-browser.js'
import type { IJourneyPage } from '../drivers/journey-page.js'
import type { Evidence } from '../evidence.js'
import type { JourneyContext } from '../journey-context.js'
import { JourneyDependency } from '../journey-dependency.js'
import type { IJourneyLeg } from '../journey-leg.js'
import type { IConsoleTrust } from '../live/console-trust.js'
import { CustomerCluster } from '../live/customer-cluster.js'
import { EngineInstallCommand } from '../live/engine-install-command.js'
import { AuthoritativeDnsPoller } from '../live/authoritative-dns.js'
import { DirectEngineInstall } from '../live/direct-engine-install.js'
import { DirectHive } from '../live/direct-hive.js'
import { RelayedHive } from '../live/relayed-hive.js'
import { WaitObservation, WaitTimeoutError, type Waiter } from '../waiter.js'
import { JourneyKeys, JourneyLegName, JourneyState } from './journey-keys.js'

/**
 * Leg 5e: a customer direct `hive-subdomain` hive (C5.2 follow-up A). In the cabinet the customer admin starts an Enrolled
 * enrolment with the default own-domain option (the cabinet offers no direct-subdomain option, by design) and gets the
 * one-time code and the chart version and tenant in the command it renders. The journey installs that chart version for
 * that tenant with the direct values (`level=connected`, `hosted=false`, `console.host=<label>.hives.pragmatic-tech.ai`,
 * `console.address=hive-subdomain`, `tls.mode=self-signed`) and the test-only staging ACME directory. Until the hive is
 * enrolled the console is reached on loopback (the browser maps the console and sign-in hosts to the proof cluster's
 * ingress port, trusting exactly the certificate keys served there); the Owner signs in with the initial sign-in read from
 * the cluster and connects the hive with the code and the ingress address 203.0.113.10 (TEST-NET-3). The cabinet then lists
 * the hive `Healthy`. The proof of the public record and its re-pointing is the next leg (DirectProofLeg).
 * The path refuses to start while the proof cluster holds an engine of a non-journey tenant.
 * Clean: Leave in the cabinet for every hive of the run's client that has not left, then (always) the cluster reset, then
 * (the platform deletes the record of a hive that has left) a budgeted check that the record is gone at the authoritative
 * servers, which is evidence only and never fails the clean.
 */
export class DirectInstallAndEnrolLeg implements IJourneyLeg
{
    public readonly Name = JourneyLegName.DirectInstallAndEnrol
    public readonly Dependencies = [JourneyDependency.Cabinet, JourneyDependency.CentralLogin, JourneyDependency.EntitlementDelivery, JourneyDependency.CustomerCluster]
    /**
     * Healthy needs the hive's two public certificates (Let's Encrypt DNS-01 through the platform): a first order that fails
     * is retried by the agent's certificate keeper after 60 s, then 120 s, so one or two failed orders take 4-5 minutes
     * (run 20261205t0700-ef34 missed a 3-minute budget by one retry).
     */
    public static readonly HealthyBudgetMs = 6 * 60_000
    public static readonly LeftBudgetMs = 2 * 60_000
    public static readonly PinsBudgetMs = 60_000
    /** The platform deletes the record of a hive that has left: a few minutes at most, and only evidence when slow. */
    public static readonly RecordGoneBudgetMs = 3 * 60_000
    private static readonly RecordGoneIntervalMs = 10_000
    public static readonly StepBudgetsMs: readonly number[] = [
        CustomerCluster.ResetBudgetMs, CabinetHivesPage.OpenBudgetMs, CabinetHivesPage.StartBudgetMs, CustomerCluster.InstallBudgetMs,
        DirectInstallAndEnrolLeg.PinsBudgetMs, EngineConsolePage.SignInBudgetMs, EngineConsolePage.ConnectBudgetMs, DirectInstallAndEnrolLeg.HealthyBudgetMs,
    ]
    public static readonly SlackMs = 2 * 60_000
    public readonly DeadlineMs = DirectInstallAndEnrolLeg.StepBudgetsMs.reduce((sum, ms) => sum + ms, 0) + DirectInstallAndEnrolLeg.SlackMs
    private static readonly SlowIntervalMs = 20_000
    private static readonly FastIntervalMs = 5_000
    private static readonly NoCa = ''
    private static readonly MapRule = 'MAP '
    private static readonly MapTarget = ' 127.0.0.1:'
    private static readonly RuleSeparator = ', '
    private static readonly ListSeparator = ', '
    private static readonly None = 'nothing'
    private static readonly NotYet = 'not yet'
    private static readonly Healthy = 'the cabinet to list the hive Healthy: '
    private static readonly Pinned = 'the proof cluster ingress to answer the console TLS probe'
    private static readonly Gone = 'the cabinet to list the hive Left: '
    private static readonly ResetDone = 'reset the proof cluster (removed: '
    private static readonly ResetAfter = 'reset the proof cluster after the run (removed: '
    private static readonly Close = ')'
    private static readonly StartedEnrolment = 'started an enrolment in the cabinet at level enrolled (the default own-domain option, whose chart version and tenant the direct install takes), for the direct hive '
    private static readonly InstalledPrefix = 'installed the cabinet chart '
    private static readonly InstalledVersion = ' --version '
    private static readonly InstalledSuffix = ' with the direct values (hive-subdomain), console host '
    private static readonly ConnectedPrefix = 'connected the hive in the engine console (direct hive subdomain, ingress address ' + DirectHive.IngressAddress + ', reached on loopback until enrolled): '
    private static readonly HealthyShown = 'the cabinet lists the hive Healthy: '
    private static readonly LeftShown = 'left the hive in the cabinet: '
    private static readonly NoHive = 'no hive of the run is left to leave'
    private static readonly NonJourneyTenant = 'the proof cluster already holds an engine of a non-journey tenant (refusing to reset it): '
    private static readonly JourneyTenantPrefix = 'journey-'
    private static readonly RecordGone = ' is gone at the authoritative servers'
    private static readonly RecordStays = ' still answers at the authoritative servers after the budget (the platform deletes it once the hive has left): '
    private static readonly RecordPrefix = 'the record '
    private static readonly CleanFailed = 'leaving the hive and resetting the cluster both failed: '
    private static readonly FailureSeparator = '; '

    public constructor(
        private readonly browser: IJourneyBrowser,
        private readonly hives: CabinetHivesPage,
        private readonly cluster: CustomerCluster,
        private readonly trust: IConsoleTrust,
        private readonly waiter: Waiter,
        private readonly evidence: Evidence,
        private readonly dns: AuthoritativeDnsPoller | undefined = undefined,
        private readonly acmeDirectory: string = RelayedHive.StagingAcmeDirectory)
    {
    }

    public async Run(context: JourneyContext): Promise<void>
    {
        const L = DirectInstallAndEnrolLeg
        const clientName = context.Require(JourneyKeys.ClientName)
        const tenant = context.Require(JourneyKeys.Tenant)
        const label = DirectHive.LabelFor(context.RunId, tenant)
        const host = DirectHive.HostFor(label)
        let hive = context.Get(JourneyKeys.Hive)
        if (hive === undefined)
        {
            // A run that stopped before the connect starts over: the code it had is used or expired. A journey owns the proof cluster; anyone else's engine on it is left alone.
            const existing = await this.cluster.EngineTenant()
            if (existing !== undefined && !existing.startsWith(L.JourneyTenantPrefix))
            {
                throw new Error(L.NonJourneyTenant + existing)
            }
            this.evidence.Step(this.Name, L.ResetDone + L.Names(await this.cluster.Reset()) + L.Close)
            const page = await this.hives.Open(clientName)
            const started = await this.hives.StartEnrolment(page, false)
            this.evidence.Step(this.Name, L.StartedEnrolment + host)
            // The own-domain command names the chart version and tenant; the direct values are the journey's own.
            const command = EngineInstallCommand.Parse(started.CommandFirstLine, started.CommandTenantLine, tenant)
            context.Set(JourneyKeys.ConsoleUrl, DirectHive.UrlFor(label))
            context.Set(JourneyKeys.ConsoleHost, host)
            context.Set(JourneyKeys.IdpHost, DirectHive.IdpHostFor(label))
            context.Set(JourneyKeys.HiveState, JourneyState.EngineInstalling)
            await this.cluster.Install(DirectEngineInstall.Argv(command, host, this.cluster.Context, this.acmeDirectory))
            context.Set(JourneyKeys.HiveState, JourneyState.EngineInstalled)
            this.evidence.Step(this.Name, L.InstalledPrefix + EngineInstallCommand.Chart + L.InstalledVersion + command.Version + L.InstalledSuffix + host)
            const consolePage = await this.ConsolePage(context)
            const engine = this.Console(context)
            await engine.SignIn(consolePage, () => this.cluster.Owner())
            hive = await engine.Connect(consolePage, started.Code, false, EngineConsolePage.DirectAddressSuffix, DirectHive.IngressAddress)
            context.Set(JourneyKeys.Hive, hive)
            context.Set(JourneyKeys.HiveState, JourneyState.HiveEnrolled)
            this.evidence.Step(this.Name, L.ConnectedPrefix + hive)
        }
        const enrolled = hive
        await this.waiter.Until(L.Healthy + enrolled, async () =>
        {
            const page = await this.hives.Open(clientName)
            return await this.hives.IsHealthy(page, enrolled) ? WaitObservation.Met(true, enrolled) : WaitObservation.NotYet<boolean>(L.NotYet)
        }, L.HealthyBudgetMs, L.SlowIntervalMs)
        this.evidence.Step(this.Name, L.HealthyShown + enrolled)
    }

    public async Clean(context: JourneyContext): Promise<void>
    {
        const L = DirectInstallAndEnrolLeg
        const reset = context.Get(JourneyKeys.HiveState) !== undefined
        const failures: unknown[] = []
        try
        {
            await this.LeaveAll(context)
        }
        catch (error)
        {
            failures.push(error)
        }
        // The cluster reset runs whether leaving worked or not; when both fail, both are reported.
        if (reset)
        {
            try
            {
                this.evidence.Step(this.Name, L.ResetAfter + L.Names(await this.cluster.Reset()) + L.Close)
            }
            catch (error)
            {
                failures.push(error)
            }
        }
        if (failures.length === 0)
        {
            await this.RecordGone(context)
        }
        if (failures.length === 1)
        {
            throw failures[0]
        }
        if (failures.length > 1)
        {
            throw new AggregateError(failures, L.CleanFailed + failures.map(failure => failure instanceof Error ? failure.message : String(failure)).join(L.FailureSeparator))
        }
    }

    /** Evidence only: the platform deletes the hive's record once it has left; a slow deletion is logged, never a failure. */
    private async RecordGone(context: JourneyContext): Promise<void>
    {
        const L = DirectInstallAndEnrolLeg
        const host = context.Get(JourneyKeys.ConsoleHost)
        if (this.dns === undefined || host === undefined || context.Get(JourneyKeys.HiveState) !== JourneyState.HiveLeft)
        {
            return
        }
        try
        {
            await this.dns.AwaitGone(host, L.RecordGoneBudgetMs, L.RecordGoneIntervalMs)
            this.evidence.Step(this.Name, L.RecordPrefix + host + L.RecordGone)
        }
        catch (error)
        {
            if (!(error instanceof WaitTimeoutError))
            {
                throw error
            }
            this.evidence.Step(this.Name, L.RecordPrefix + host + L.RecordStays + error.message)
        }
    }

    /** Every hive the run's client lists that has not left. */
    private async LeaveAll(context: JourneyContext): Promise<void>
    {
        const L = DirectInstallAndEnrolLeg
        const clientName = context.Get(JourneyKeys.ClientName)
        if (clientName === undefined || context.Get(JourneyKeys.HiveState) === undefined)
        {
            this.evidence.Step(this.Name, L.NoHive)
            return
        }
        let page = await this.hives.Open(clientName)
        const open: string[] = []
        for (const hive of await this.hives.HiveIds(page))
        {
            if (!await this.hives.IsLeft(page, hive))
            {
                open.push(hive)
            }
        }
        if (open.length === 0)
        {
            this.evidence.Step(this.Name, L.NoHive)
        }
        for (const hive of open)
        {
            await this.hives.Leave(page, hive)
            await this.waiter.Until(L.Gone + hive, async () =>
            {
                page = await this.hives.Open(clientName)
                return await this.hives.IsLeft(page, hive) ? WaitObservation.Met(true, hive) : WaitObservation.NotYet<boolean>(L.NotYet)
            }, L.LeftBudgetMs, L.SlowIntervalMs)
            this.evidence.Step(this.Name, L.LeftShown + hive)
        }
        context.Set(JourneyKeys.HiveState, JourneyState.HiveLeft)
    }

    /**
     * The console's browser: both public names mapped to the proof cluster's ingress (loopback, the console port), trusting
     * the keys the ingress serves now.
     */
    private async ConsolePage(context: JourneyContext): Promise<IJourneyPage>
    {
        const L = DirectInstallAndEnrolLeg
        const hosts = [context.Require(JourneyKeys.ConsoleHost), context.Require(JourneyKeys.IdpHost)]
        const port = Number(EngineInstallCommand.ConsolePort)
        const pins = await this.waiter.Until(L.Pinned, async () =>
        {
            const found = await this.trust.Pins(hosts, port, L.NoCa)
            return WaitObservation.Met(found, String(found.length))
        }, L.PinsBudgetMs, L.FastIntervalMs)
        const rules = hosts.map(host => L.MapRule + host + L.MapTarget + EngineInstallCommand.ConsolePort).join(L.RuleSeparator)
        return this.browser.ConsolePage(pins, rules)
    }

    private Console(context: JourneyContext): EngineConsolePage
    {
        return new EngineConsolePage(context.Require(JourneyKeys.ConsoleUrl), context.Require(JourneyKeys.ConsoleHost), this.waiter, this.waiter.Clock)
    }

    private static Names(names: readonly string[]): string
    {
        return names.length === 0 ? DirectInstallAndEnrolLeg.None : names.join(DirectInstallAndEnrolLeg.ListSeparator)
    }
}
