import { Resolver, resolve4, resolveNs } from 'node:dns/promises'
import { WaitObservation, type Waiter } from '../waiter.js'

/** What the direct proof asks of public DNS: a name's A records at the zone's authoritative servers; a fake in leg tests. */
export interface IAuthoritativeDns
{
    /** The A records of `host` now: none for NXDOMAIN or an empty answer; throws when no authoritative server answered. */
    ResolveIpv4(host: string): Promise<string[]>
}

/**
 * The real thing: the zone's NS records (via the system resolver), their addresses, then a resolver that asks exactly
 * those servers, so no caching resolver (its negative cache would stall a poll) is ever in the path.
 */
export class NodeAuthoritativeDns implements IAuthoritativeDns
{
    private static readonly NotFound = ['ENOTFOUND', 'ENODATA']
    private static readonly NoServers = 'no authoritative name server address found for '
    private resolver: Resolver | undefined

    public constructor(private readonly zone: string)
    {
    }

    public async ResolveIpv4(host: string): Promise<string[]>
    {
        const resolver = await this.Authoritative()
        try
        {
            return await resolver.resolve4(host)
        }
        catch (error)
        {
            if (NodeAuthoritativeDns.NotFound.includes((error as NodeJS.ErrnoException).code ?? ''))
            {
                return []
            }
            throw error
        }
    }

    private async Authoritative(): Promise<Resolver>
    {
        if (this.resolver === undefined)
        {
            const addresses: string[] = []
            for (const name of await resolveNs(this.zone))
            {
                addresses.push(...await resolve4(name))
            }
            if (addresses.length === 0)
            {
                throw new Error(NodeAuthoritativeDns.NoServers + this.zone)
            }
            const resolver = new Resolver({ timeout: 5000, tries: 2 })
            resolver.setServers(addresses)
            this.resolver = resolver
        }
        return this.resolver
    }
}

/** Polls a name's A records at the authoritative servers until they are an address, or gone, within a budget. */
export class AuthoritativeDnsPoller
{
    private static readonly Separator = ', '
    private static readonly NoRecord = 'no record'
    private static readonly Pointing = 'the A record of '
    private static readonly PointingTo = ' to be exactly '
    private static readonly GoneCondition = 'the A record to be gone: '

    public constructor(private readonly dns: IAuthoritativeDns, private readonly waiter: Waiter)
    {
    }

    /** Resolves once the record is exactly `expected`; WaitTimeoutError (naming what it last saw) otherwise. */
    public async AwaitAddress(host: string, expected: string, budgetMs: number, intervalMs: number): Promise<void>
    {
        const P = AuthoritativeDnsPoller
        await this.waiter.Until(P.Pointing + host + P.PointingTo + expected, async () =>
        {
            const found = await this.dns.ResolveIpv4(host)
            const shown = found.length === 0 ? P.NoRecord : found.join(P.Separator)
            return found.length === 1 && found[0] === expected ? WaitObservation.Met(true, shown) : WaitObservation.NotYet<boolean>(shown)
        }, budgetMs, intervalMs)
    }

    /** Resolves once the name has no A record (NXDOMAIN or empty); WaitTimeoutError otherwise. */
    public async AwaitGone(host: string, budgetMs: number, intervalMs: number): Promise<void>
    {
        const P = AuthoritativeDnsPoller
        await this.waiter.Until(P.GoneCondition + host, async () =>
        {
            const found = await this.dns.ResolveIpv4(host)
            return found.length === 0 ? WaitObservation.Met(true, P.NoRecord) : WaitObservation.NotYet<boolean>(found.join(P.Separator))
        }, budgetMs, intervalMs)
    }
}
