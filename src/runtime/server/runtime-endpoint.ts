/** Builds the per-environment runtime addresses from the origin a reach opened. */
export class RuntimeEndpoint
{
    private static readonly HttpScheme = 'http:'
    private static readonly WsScheme = 'ws:'
    private static readonly WssScheme = 'wss:'
    private static readonly AuthoritySep = '//'
    /** The query key naming the environment on the runtime websocket (read back by `EnvironmentHandle`). */
    public static readonly EnvironmentQueryKey = 'environment'
    private static readonly WsEnvironmentQuery = '/?' + RuntimeEndpoint.EnvironmentQueryKey + '='

    /** The environment server's WebSocket for an http origin: same host and port, ws scheme, `/?environment=<id>`. */
    public static WsUrlOf(httpOrigin: string, environmentId: string): string
    {
        const E = RuntimeEndpoint
        const url = new URL(httpOrigin)
        return (url.protocol === E.HttpScheme ? E.WsScheme : E.WssScheme) + E.AuthoritySep + url.host + E.WsEnvironmentQuery + environmentId
    }
}
