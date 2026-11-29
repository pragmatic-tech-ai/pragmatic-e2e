import type { Evidence } from '../evidence.js'
import type { JourneyContext } from '../journey-context.js'
import { JourneyDependency } from '../journey-dependency.js'
import type { IJourneyLeg } from '../journey-leg.js'
import type { CustomerCluster } from '../live/customer-cluster.js'
import type { IRelayedNetwork } from '../live/relayed-network.js'
import { WaitObservation, type Waiter } from '../waiter.js'
import { JourneyKeys, JourneyLegName } from './journey-keys.js'

/**
 * Leg 5d: the proof of a customer relayed-hive-subdomain hive (C5.2 Task 7 Step 3), after RelayedInstallAndEnrolLeg.
 * 1. The platform published the A records of the console and sign-in names, and they are the frontdoor's addresses
 *    (the frontdoor host's own A records).
 * 2. `https://<label>.hives.pragmatic-tech.ai/` answers 200 through the hive agent's tunnel (the certificate is not
 *    verified: the first run orders it from the ACME staging directory).
 * 3. Resilience: the hive agent pod is deleted at once; the Deployment starts another, the tunnel reconnects, and the
 *    console answers 200 again within one minute (agent back-off about 1 s, silence watchdog 90 s, edge ping 30 s).
 * Nothing here is created, so there is nothing to clean: the install leg leaves the hive and resets the cluster.
 */
export class RelayedProofLeg implements IJourneyLeg
{
    public readonly Name = JourneyLegName.RelayedProof
    public readonly Dependencies = [JourneyDependency.Cabinet, JourneyDependency.CustomerCluster]
    public static readonly DnsBudgetMs = 5 * 60_000
    /** The certificate is ordered by DNS-01 once the platform has admitted the tunnel: a few minutes. */
    public static readonly AnswerBudgetMs = 8 * 60_000
    /** The plan's bound: the console is back within a minute of the pod's deletion. */
    public static readonly RecoveryBudgetMs = 60_000
    public static readonly OkStatus = 200
    public static readonly SlackMs = 2 * 60_000
    public readonly DeadlineMs = RelayedProofLeg.DnsBudgetMs + RelayedProofLeg.AnswerBudgetMs + RelayedProofLeg.RecoveryBudgetMs + RelayedProofLeg.SlackMs
    private static readonly PollIntervalMs = 5_000
    private static readonly FastIntervalMs = 2_000
    private static readonly NotYet = 'not yet'
    private static readonly Separator = ', '
    private static readonly FrontdoorCondition = 'the frontdoor host to resolve: '
    private static readonly DnsCondition = 'the platform to publish the A record of '
    private static readonly AnswerCondition = 'the console to answer 200 through the hive agent tunnel: '
    private static readonly RecoveryCondition = 'a new hive agent pod and the console to answer 200 again: '
    private static readonly NoFrontdoor = 'the frontdoor host has no A record: '
    private static readonly NoPod = 'no hive agent pod to delete'
    private static readonly DnsShown = ' resolves to the frontdoor: '
    private static readonly AnswerShown = 'the relayed console answers 200 through the tunnel: '
    private static readonly KilledShown = 'deleted the hive agent pod '
    private static readonly RecoveredShown = 'the console answered 200 again, with a new hive agent pod, within one minute: '
    private static readonly NoClean = 'nothing to clean: the install leg leaves the hive and resets the cluster'
    private static readonly Answered = 'answered '
    private static readonly At = ' at '
    private static readonly Resolved = ' resolves to '

    public constructor(
        private readonly cluster: CustomerCluster,
        private readonly network: IRelayedNetwork,
        private readonly frontdoorHost: string,
        private readonly waiter: Waiter,
        private readonly evidence: Evidence)
    {
    }

    public async Run(context: JourneyContext): Promise<void>
    {
        const L = RelayedProofLeg
        const consoleHost = context.Require(JourneyKeys.ConsoleHost)
        const idpHost = context.Require(JourneyKeys.IdpHost)
        const url = context.Require(JourneyKeys.ConsoleUrl)
        const frontdoor = await this.waiter.Until(L.FrontdoorCondition + this.frontdoorHost, async () =>
        {
            const found = await this.network.ResolveIpv4(this.frontdoorHost)
            return found.length > 0 ? WaitObservation.Met(found, found.join(L.Separator)) : WaitObservation.NotYet<string[]>(L.NoFrontdoor + this.frontdoorHost)
        }, L.DnsBudgetMs, L.PollIntervalMs)
        for (const host of [consoleHost, idpHost])
        {
            const found = await this.waiter.Until(L.DnsCondition + host, async () =>
            {
                const addresses = await this.network.ResolveIpv4(host)
                const ours = addresses.length > 0 && addresses.every(address => frontdoor.includes(address))
                return ours ? WaitObservation.Met(addresses, addresses.join(L.Separator)) : WaitObservation.NotYet<string[]>(addresses.length === 0 ? L.NotYet : host + L.Resolved + addresses.join(L.Separator))
            }, L.DnsBudgetMs, L.PollIntervalMs)
            this.evidence.Step(this.Name, host + L.DnsShown + found.join(L.Separator))
        }
        await this.AwaitOk(L.AnswerCondition + url, url, L.AnswerBudgetMs, L.PollIntervalMs)
        this.evidence.Step(this.Name, L.AnswerShown + url)
        const killed = await this.cluster.KillAgentPods()
        if (killed.length === 0)
        {
            throw new Error(L.NoPod)
        }
        this.evidence.Step(this.Name, L.KilledShown + killed.join(L.Separator))
        await this.waiter.Until(L.RecoveryCondition + url, async () =>
        {
            const pods = await this.cluster.AgentPods()
            if (!pods.some(pod => !killed.includes(pod)))
            {
                return WaitObservation.NotYet<boolean>(L.NotYet)
            }
            const status = await this.network.Status(url)
            return status === L.OkStatus ? WaitObservation.Met(true, url) : WaitObservation.NotYet<boolean>(L.Answered + status + L.At + url)
        }, L.RecoveryBudgetMs, L.FastIntervalMs)
        this.evidence.Step(this.Name, L.RecoveredShown + url)
    }

    public async Clean(_context: JourneyContext): Promise<void>
    {
        this.evidence.Step(this.Name, RelayedProofLeg.NoClean)
    }

    private async AwaitOk(condition: string, url: string, budgetMs: number, intervalMs: number): Promise<void>
    {
        const L = RelayedProofLeg
        await this.waiter.Until(condition, async () =>
        {
            const status = await this.network.Status(url)
            return status === L.OkStatus ? WaitObservation.Met(true, url) : WaitObservation.NotYet<boolean>(L.Answered + status + L.At + url)
        }, budgetMs, intervalMs)
    }
}
