import { BrowserOwnerSessionOpener, LazyOwnerApi, type IOwnerSessionOpener } from './lazy-owner-api.js'
import { StackLoopGraphs, TenantApiLoopEnvironments, type ILoopEnvironments, type ILoopGraphs } from './loop-environments.js'
import type { ILoopApi } from './loop-api.js'
import { OperatorApiClient, type FetchFunction, type IOperatorApi } from './operator-api-client.js'
import { NodeWsSocket, WsChannelClient, type WsSocketFactory } from './ws-channel-client.js'

/** The tenant owner's sign-in. `origin` defaults to the runtime's base URL. */
export interface TenantOwnerCredentials
{
    email: string
    password: string
    origin?: string
}

/** Test seams: a fake fetch, owner-session opener or socket factory replace the real transports. */
export interface ServerRuntimeOptions
{
    fetch?: FetchFunction
    ownerOpener?: IOwnerSessionOpener
    wsFactory?: WsSocketFactory
}

/**
 * The server runtime: drives the backend's HTTP/WS APIs from a base URL, knowing nothing of the console's internals. It
 * hands out the operator client, the tenant owner API, the environment and graph drivers, and generic WS channels.
 */
export class ServerRuntime
{
    private static readonly HttpPrefix = /^http/
    private static readonly WsScheme = 'ws'
    private static readonly OwnerAlreadySetMessage = 'TenantOwner(credentials) was already called on this runtime; use a new ServerRuntime for another owner'
    private static readonly NoOwnerMessage = 'call TenantOwner(credentials) before Environments() or Graphs()'

    private readonly ownerOpener: IOwnerSessionOpener
    private owner: LazyOwnerApi | undefined

    public constructor(private readonly baseUrl: string, private readonly options: ServerRuntimeOptions = {})
    {
        this.ownerOpener = options.ownerOpener ?? new BrowserOwnerSessionOpener()
    }

    public Operator(): IOperatorApi
    {
        return new OperatorApiClient(this.baseUrl, this.options.fetch)
    }

    /** The tenant owner's API (signed in lazily on first call); remembered for Environments() and Graphs(). */
    public TenantOwner(credentials: TenantOwnerCredentials): ILoopApi
    {
        if (this.owner !== undefined)
        {
            throw new Error(ServerRuntime.OwnerAlreadySetMessage)
        }
        this.owner = new LazyOwnerApi(credentials.origin ?? this.baseUrl, credentials.email, credentials.password, this.ownerOpener)
        return this.owner
    }

    public Environments(): ILoopEnvironments
    {
        return new TenantApiLoopEnvironments(this.RequireOwner())
    }

    public Graphs(): ILoopGraphs
    {
        return new StackLoopGraphs(this.RequireOwner())
    }

    /** A generic action-keyed WS channel at `path` on the backend (the http base URL's ws counterpart). */
    public WsChannel(path: string): WsChannelClient
    {
        return new WsChannelClient(this.baseUrl.replace(ServerRuntime.HttpPrefix, ServerRuntime.WsScheme) + path, this.options.wsFactory ?? (u => new NodeWsSocket(u)))
    }

    public async Close(): Promise<void>
    {
        await this.owner?.Close()
    }

    private RequireOwner(): LazyOwnerApi
    {
        if (this.owner === undefined)
        {
            throw new Error(ServerRuntime.NoOwnerMessage)
        }
        return this.owner
    }
}
