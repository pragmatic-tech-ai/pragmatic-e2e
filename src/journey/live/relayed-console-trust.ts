import { connect } from 'node:tls'
import type { IConsoleTrust } from './console-trust.js'
import { ConsoleTrust } from './console-trust.js'

/**
 * The console of a relayed hive before it is enrolled: the cluster's ingress answers on loopback with whatever
 * certificate it holds until the hive agent has ordered the real one (that needs the enrolment this very leg performs),
 * so nothing can chain to a CA yet. The pins are the SPKI of the certificate served now, read without verification; the
 * browser accepts exactly those keys, on the loopback the hosts are mapped to.
 */
export class RelayedConsoleTrust implements IConsoleTrust
{
    private static readonly Loopback = '127.0.0.1'
    private static readonly TimeoutMs = 15_000
    private static readonly TimedOut = 'the relayed console did not answer the TLS probe: '
    private static readonly Separator = ': '
    private static readonly TimeoutEvent = 'timeout'
    private static readonly ErrorEvent = 'error'

    public async Pins(hosts: readonly string[], port: number, _caPem: string): Promise<string[]>
    {
        const pins: string[] = []
        for (const host of hosts)
        {
            const pin = await this.PinOf(host, port)
            if (!pins.includes(pin))
            {
                pins.push(pin)
            }
        }
        return pins
    }

    private PinOf(host: string, port: number): Promise<string>
    {
        const C = RelayedConsoleTrust
        return new Promise((resolve, reject) =>
        {
            const socket = connect({ host: C.Loopback, port, servername: host, rejectUnauthorized: false, timeout: C.TimeoutMs }, () =>
            {
                const served = socket.getPeerCertificate(false)
                socket.destroy()
                resolve(ConsoleTrust.PinOfCertificate(served.raw))
            })
            socket.on(C.TimeoutEvent, () =>
            {
                socket.destroy()
                reject(new Error(C.TimedOut + host))
            })
            socket.on(C.ErrorEvent, error => reject(new Error(C.TimedOut + host + C.Separator + error.message)))
        })
    }
}
