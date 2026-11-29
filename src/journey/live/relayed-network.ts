import { resolve4 } from 'node:dns/promises'
import { request } from 'node:https'

/** What the relayed proof asks of the public network: a name's IPv4 addresses and a URL's status; a fake in leg tests. */
export interface IRelayedNetwork
{
    /** The A records of `host` now (none when it does not resolve yet). */
    ResolveIpv4(host: string): Promise<string[]>
    /** The HTTPS status `url` answers, accepting any certificate (a staging issuer); 0 when nothing answered. */
    Status(url: string): Promise<number>
}

/** The real network: the system resolver and a GET that does not verify the certificate chain. */
export class NodeRelayedNetwork implements IRelayedNetwork
{
    private static readonly Get = 'GET'
    private static readonly TimeoutMs = 10_000
    private static readonly ErrorEvent = 'error'
    private static readonly TimeoutEvent = 'timeout'
    private static readonly NoAnswer = 0

    public async ResolveIpv4(host: string): Promise<string[]>
    {
        try
        {
            return await resolve4(host)
        }
        catch
        {
            return []
        }
    }

    public Status(url: string): Promise<number>
    {
        const N = NodeRelayedNetwork
        return new Promise(done =>
        {
            const call = request(url, { method: N.Get, rejectUnauthorized: false, timeout: N.TimeoutMs, agent: false }, response =>
            {
                response.resume()
                done(response.statusCode ?? N.NoAnswer)
            })
            call.on(N.ErrorEvent, () => done(N.NoAnswer))
            call.on(N.TimeoutEvent, () =>
            {
                call.destroy()
                done(N.NoAnswer)
            })
            call.end()
        })
    }
}
