/** Builds the per-environment runtime addresses from the origin a reach opened. */
export class RuntimeEndpoint
{
    private static readonly HttpScheme = 'http:'
    private static readonly WsScheme = 'ws:'
    private static readonly WssScheme = 'wss:'
    private static readonly AuthoritySep = '//'
    private static readonly WsEnvironmentQuery = '/?environment='

    /** The environment server's WebSocket for an http origin: same host and port, ws scheme, `/?environment=<id>`. */
    public static WsUrlOf(httpOrigin: string, environmentId: string): string
    {
        const E = RuntimeEndpoint
        const url = new URL(httpOrigin)
        return (url.protocol === E.HttpScheme ? E.WsScheme : E.WssScheme) + E.AuthoritySep + url.host + E.WsEnvironmentQuery + environmentId
    }
}
