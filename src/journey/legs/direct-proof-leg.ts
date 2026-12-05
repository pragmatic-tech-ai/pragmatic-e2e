import type { Evidence } from '../evidence.js'
import type { JourneyContext } from '../journey-context.js'
import { JourneyDependency } from '../journey-dependency.js'
import type { IJourneyLeg } from '../journey-leg.js'
import type { AuthoritativeDnsPoller } from '../live/authoritative-dns.js'
import { DirectHive } from '../live/direct-hive.js'
import type { IngressServiceSimulator } from '../live/ingress-service-simulator.js'
import { JourneyKeys, JourneyLegName, JourneyState } from './journey-keys.js'

/**
 * Leg 5f: the proof of a customer direct `hive-subdomain` hive's automatic DNS re-pointing (C5.2 follow-up A), after
 * DirectInstallAndEnrolLeg.
 * 1. The public record `<label>.hives.pragmatic-tech.ai` is the address typed at enrolment (203.0.113.10), read at the
 *    zone's authoritative name servers (never a caching resolver).
 * 2. A cloud load balancer re-provision is simulated on the proof cluster: the `ingress-nginx-controller` Service status
 *    is set to 203.0.113.20 (through the status subresource; when the API server refuses it on a non-LoadBalancer Service
 *    the type is switched to LoadBalancer first and its original type recorded for the restore).
 * 3. With no other action the authoritative record becomes 203.0.113.20: the hive's agent observed the address, reported it
 *    over the signed channel, and the platform re-pointed the record.
 * Clean: the Service is restored (status cleared, the original type put back when it was switched). The hive itself is left
 * and the cluster reset by the install leg's clean.
 */
export class DirectProofLeg implements IJourneyLeg
{
    public readonly Name = JourneyLegName.DirectProof
    public readonly Dependencies = [JourneyDependency.Cabinet, JourneyDependency.CustomerCluster]
    /** The platform publishes the record on enrolment (negative answers are never cached here: the authoritative servers are asked). */
    public static readonly RecordBudgetMs = 3 * 60_000
    /** The agent's report tick plus the platform's reconcile: a few minutes. */
    public static readonly RepointBudgetMs = 6 * 60_000
    public static readonly SlackMs = 2 * 60_000
    public readonly DeadlineMs = DirectProofLeg.RecordBudgetMs + DirectProofLeg.RepointBudgetMs + DirectProofLeg.SlackMs
    private static readonly PollIntervalMs = 10_000
    private static readonly NoText = ''
    private static readonly RecordShown = ' is the enrolment address at the authoritative servers: '
    private static readonly StatusSet = 'set the ingress-nginx-controller Service status.loadBalancer to '
    private static readonly WasType = ' (its type is '
    private static readonly Switched = 'switched the ingress-nginx-controller Service from '
    private static readonly SwitchedTo = ' to LoadBalancer (the API server refused the status on it); restored on clean'
    private static readonly Repointed = ' re-pointed to '
    private static readonly NoAction = ' at the authoritative servers, with no other action'
    private static readonly Restored = 'restored the ingress-nginx-controller Service: status cleared'
    private static readonly TypeRestored = ', type back to '
    private static readonly NothingToRestore = 'nothing to restore: the ingress Service was not changed'
    private static readonly Close = ')'

    public constructor(
        private readonly simulator: IngressServiceSimulator,
        private readonly dns: AuthoritativeDnsPoller,
        private readonly evidence: Evidence)
    {
    }

    public async Run(context: JourneyContext): Promise<void>
    {
        const L = DirectProofLeg
        const host = context.Require(JourneyKeys.ConsoleHost)
        await this.dns.AwaitAddress(host, DirectHive.IngressAddress, L.RecordBudgetMs, L.PollIntervalMs)
        this.evidence.Step(this.Name, host + L.RecordShown + DirectHive.IngressAddress)
        const change = await this.simulator.Simulate(DirectHive.ReprovisionedAddress)
        context.Set(JourneyKeys.IngressSimulation, JourneyState.IngressSimulated)
        this.evidence.Step(this.Name, L.StatusSet + DirectHive.ReprovisionedAddress + L.WasType + change.OriginalType + L.Close)
        if (change.TypeSwitched)
        {
            context.Set(JourneyKeys.IngressServiceType, change.OriginalType)
            this.evidence.Step(this.Name, L.Switched + change.OriginalType + L.SwitchedTo)
        }
        await this.dns.AwaitAddress(host, DirectHive.ReprovisionedAddress, L.RepointBudgetMs, L.PollIntervalMs)
        this.evidence.Step(this.Name, host + L.Repointed + DirectHive.ReprovisionedAddress + L.NoAction)
    }

    public async Clean(context: JourneyContext): Promise<void>
    {
        const L = DirectProofLeg
        if (context.Get(JourneyKeys.IngressSimulation) !== JourneyState.IngressSimulated)
        {
            this.evidence.Step(this.Name, L.NothingToRestore)
            return
        }
        const original = context.Get(JourneyKeys.IngressServiceType)
        await this.simulator.Restore(original)
        context.Set(JourneyKeys.IngressSimulation, JourneyState.IngressRestored)
        this.evidence.Step(this.Name, L.Restored + (original === undefined ? L.NoText : L.TypeRestored + original))
    }
}
