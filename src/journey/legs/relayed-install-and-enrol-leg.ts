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
import { RelayedHive } from '../live/relayed-hive.js'
import { RenderedEngineInstall } from '../live/rendered-engine-install.js'
import { WaitObservation, type Waiter } from '../waiter.js'
import { JourneyKeys, JourneyLegName, JourneyState } from './journey-keys.js'

/**
 * Leg 5c: a customer relayed-hive-subdomain hive (C5.2 Task 7 Step 3; C5.2 follow-up B). In the cabinet the customer admin
 * starts an Enrolled enrolment, picking the relayed Pragmatic subdomain (the platform's suggested label is replaced by the
 * run's own so its public names are known) and gets the one-time code and the install command as the platform renders it
 * (`level=connected`, `console.host=<label>.hives.pragmatic-tech.ai`, `console.address=relayed-hive-subdomain`,
 * `tls.mode=self-signed`, no TLS Secret). The journey installs that command as rendered; the only flag it adds is the
 * test-only staging ACME directory (a production-ACME certificate would spend the rate limit): the cluster's ingress is
 * not published to the internet. Until the hive is
 * enrolled the platform has not admitted its tunnel, so the console is reached on loopback (the browser maps the console
 * and sign-in hosts to the proof cluster's ingress port, trusting exactly the certificate keys served there); the Owner
 * signs in with the initial sign-in read from the cluster and connects the hive with the code. The cabinet then lists
 * the hive `Healthy`. The proof of the public name and the tunnel is the next leg (RelayedProofLeg).
 * Clean: Leave in the cabinet for every hive of the run's client that has not left, then (always) the cluster reset.
 */
export class RelayedInstallAndEnrolLeg implements IJourneyLeg
{
    public readonly Name = JourneyLegName.RelayedInstallAndEnrol
    public readonly Dependencies = [JourneyDependency.Cabinet, JourneyDependency.CentralLogin, JourneyDependency.EntitlementDelivery, JourneyDependency.CustomerCluster]
    /**
     * Healthy needs the hive's two public certificates (Let's Encrypt DNS-01 through the platform): a first order that fails
     * is retried by the agent's certificate keeper after 60 s, then 120 s, so one or two failed orders take 4-5 minutes
     * (run 20261205t0700-ef34 missed a 3-minute budget by one retry).
     */
    public static readonly HealthyBudgetMs = 6 * 60_000
    public static readonly LeftBudgetMs = 2 * 60_000
    public static readonly PinsBudgetMs = 60_000
    public static readonly StepBudgetsMs: readonly number[] = [
        CustomerCluster.ResetBudgetMs, CabinetHivesPage.OpenBudgetMs, CabinetHivesPage.StartBudgetMs, CustomerCluster.InstallBudgetMs,
        RelayedInstallAndEnrolLeg.PinsBudgetMs, EngineConsolePage.SignInBudgetMs, EngineConsolePage.ConnectBudgetMs, RelayedInstallAndEnrolLeg.HealthyBudgetMs,
    ]
    public static readonly SlackMs = 2 * 60_000
    public readonly DeadlineMs = RelayedInstallAndEnrolLeg.StepBudgetsMs.reduce((sum, ms) => sum + ms, 0) + RelayedInstallAndEnrolLeg.SlackMs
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
    private static readonly StartedEnrolment = 'started an enrolment in the cabinet at level enrolled, picking the relayed Pragmatic subdomain, for the relayed hive '
    private static readonly InstalledPrefix = 'installed the cabinet chart '
    private static readonly InstalledVersion = ' --version '
    private static readonly InstalledSuffix = ' as the cabinet rendered it (relayed-hive-subdomain), console host '
    private static readonly ConnectedPrefix = 'connected the hive in the engine console (relayed subdomain, reached on loopback until enrolled): '
    private static readonly HealthyShown = 'the cabinet lists the hive Healthy: '
    private static readonly LeftShown = 'left the hive in the cabinet: '
    private static readonly NoHive = 'no hive of the run is left to leave'
    private static readonly ConsoleHostSetting = 'console.host'
    private static readonly ConsoleAddressSetting = 'console.address'
    private static readonly RelayedAddress = 'relayed-hive-subdomain'
    private static readonly TlsModeSetting = 'tls.mode'
    private static readonly SelfSigned = 'self-signed'
    private static readonly CleanFailed = 'leaving the hive and resetting the cluster both failed: '
    private static readonly FailureSeparator = '; '

    public constructor(
        private readonly browser: IJourneyBrowser,
        private readonly hives: CabinetHivesPage,
        private readonly cluster: CustomerCluster,
        private readonly trust: IConsoleTrust,
        private readonly waiter: Waiter,
        private readonly evidence: Evidence,
        private readonly acmeDirectory: string = RelayedHive.StagingAcmeDirectory)
    {
    }

    public async Run(context: JourneyContext): Promise<void>
    {
        const L = RelayedInstallAndEnrolLeg
        const clientName = context.Require(JourneyKeys.ClientName)
        const tenant = context.Require(JourneyKeys.Tenant)
        const label = RelayedHive.LabelFor(context.RunId, tenant)
        const host = RelayedHive.HostFor(label)
        let hive = context.Get(JourneyKeys.Hive)
        if (hive === undefined)
        {
            // A run that stopped before the connect starts over: the code it had is used or expired.
            this.evidence.Step(this.Name, L.ResetDone + L.Names(await this.cluster.Reset()) + L.Close)
            const page = await this.hives.Open(clientName)
            const started = await this.hives.StartEnrolment(page, false, label)
            this.evidence.Step(this.Name, L.StartedEnrolment + host)
            // The cabinet's own rendering is installed as it is: the console host, the address option and the TLS mode must be the ones the proof relies on.
            const command = RenderedEngineInstall.Parse(started.Command, tenant)
            command.Require(L.ConsoleHostSetting, host)
            command.Require(L.ConsoleAddressSetting, L.RelayedAddress)
            command.Require(L.TlsModeSetting, L.SelfSigned)
            context.Set(JourneyKeys.ConsoleUrl, RelayedHive.UrlFor(label))
            context.Set(JourneyKeys.ConsoleHost, host)
            context.Set(JourneyKeys.IdpHost, RelayedHive.IdpHostFor(label))
            context.Set(JourneyKeys.HiveState, JourneyState.EngineInstalling)
            await this.cluster.Install(command.Argv(this.cluster.Context, this.acmeDirectory))
            context.Set(JourneyKeys.HiveState, JourneyState.EngineInstalled)
            this.evidence.Step(this.Name, L.InstalledPrefix + EngineInstallCommand.Chart + L.InstalledVersion + command.Version + L.InstalledSuffix + host)
            const consolePage = await this.ConsolePage(context)
            const engine = this.Console(context)
            await engine.SignIn(consolePage, () => this.cluster.Owner())
            hive = await engine.Connect(consolePage, started.Code, false, EngineConsolePage.RelayedAddressSuffix)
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
        const L = RelayedInstallAndEnrolLeg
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
        if (failures.length === 1)
        {
            throw failures[0]
        }
        if (failures.length > 1)
        {
            throw new AggregateError(failures, L.CleanFailed + failures.map(failure => failure instanceof Error ? failure.message : String(failure)).join(L.FailureSeparator))
        }
    }

    /** Every hive the run's client lists that has not left. */
    private async LeaveAll(context: JourneyContext): Promise<void>
    {
        const L = RelayedInstallAndEnrolLeg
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
        const L = RelayedInstallAndEnrolLeg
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
        return names.length === 0 ? RelayedInstallAndEnrolLeg.None : names.join(RelayedInstallAndEnrolLeg.ListSeparator)
    }
}
