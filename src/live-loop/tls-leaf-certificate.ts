import { connect } from 'node:tls'

/** Reads the server certificate a TLS endpoint presents (not verified: the caller pins it against a CA it holds), as PEM. */
export class TlsLeafCertificate
{
    private static readonly Loopback = '127.0.0.1'
    private static readonly SecureEvent = 'secureConnect'
    private static readonly ErrorEvent = 'error'
    private static readonly Base64 = 'base64'
    private static readonly LineWidth = 64
    private static readonly Begin = '-----BEGIN CERTIFICATE-----\n'
    private static readonly End = '-----END CERTIFICATE-----\n'
    private static readonly NewLine = '\n'

    /** Pure: a DER certificate as a PEM block. */
    public static ToPem(der: Buffer): string
    {
        const T = TlsLeafCertificate
        const lines = der.toString(T.Base64).match(new RegExp('.{1,' + String(T.LineWidth) + '}', 'g')) ?? []
        return T.Begin + lines.join(T.NewLine) + T.NewLine + T.End
    }

    /** The certificate served on loopback `port` for the name `serverName` (SNI), as PEM. */
    public static Fetch(port: number, serverName: string): Promise<string>
    {
        const T = TlsLeafCertificate
        return new Promise((done, fail) =>
        {
            const socket = connect({ host: T.Loopback, port, servername: serverName, rejectUnauthorized: false })
            socket.once(T.SecureEvent, () =>
            {
                const der = socket.getPeerCertificate().raw
                socket.end()
                done(T.ToPem(der))
            })
            socket.once(T.ErrorEvent, fail)
        })
    }
}
