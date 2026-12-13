import { WebSocket } from 'ws'

/** The socket surface the channel client needs; the `ws`-backed one is production, tests inject a fake. */
export interface IWsSocket
{
    Open(): Promise<void>
    Send(data: string): void
    OnMessage(handler: (data: string) => void): void
    Close(): void
}

/** Creates the socket for a URL. */
export type WsSocketFactory = (url: string) => IWsSocket

/** A `ws` package socket. */
export class NodeWsSocket implements IWsSocket
{
    private static readonly OpenEvent = 'open'
    private static readonly ErrorEvent = 'error'
    private static readonly MessageEvent = 'message'

    private readonly socket: WebSocket

    public constructor(url: string)
    {
        this.socket = new WebSocket(url)
    }

    public Open(): Promise<void>
    {
        const S = NodeWsSocket
        return new Promise<void>((resolve, reject) =>
        {
            this.socket.once(S.OpenEvent, () => resolve())
            this.socket.once(S.ErrorEvent, err => reject(err))
        })
    }

    public Send(data: string): void
    {
        this.socket.send(data)
    }

    public OnMessage(handler: (data: string) => void): void
    {
        this.socket.on(NodeWsSocket.MessageEvent, raw => handler(String(raw)))
    }

    public Close(): void
    {
        this.socket.close()
    }
}

/**
 * A generic action-keyed WebSocket channel: open it, send `{ action, ...payload }`, await the first reply carrying the same
 * `action`. No channel-specific message schema lives here; the tests that use a channel add theirs on top.
 */
export class WsChannelClient
{
    private static readonly ActionKey = 'action'
    private static readonly DefaultTimeoutMs = 30_000
    private static readonly NotOpenPrefix = 'ws channel is not open: '
    private static readonly TimedOutPrefix = 'ws channel request timed out: '

    private socket: IWsSocket | undefined
    private readonly waiters = new Map<string, (reply: Record<string, unknown>) => void>()

    public constructor(
        private readonly url: string,
        private readonly factory: WsSocketFactory = u => new NodeWsSocket(u),
        private readonly timeoutMs: number = WsChannelClient.DefaultTimeoutMs)
    {
    }

    public async Open(): Promise<void>
    {
        const socket = this.factory(this.url)
        socket.OnMessage(data => this.Dispatch(data))
        await socket.Open()
        this.socket = socket
    }

    /** Sends the action-keyed message and resolves with the first reply whose action matches. */
    public Request(action: string, payload: Record<string, unknown> = {}): Promise<Record<string, unknown>>
    {
        const C = WsChannelClient
        const socket = this.socket
        if (socket === undefined)
        {
            return Promise.reject(new Error(C.NotOpenPrefix + action))
        }
        return new Promise((resolve, reject) =>
        {
            const timer = setTimeout(() =>
            {
                this.waiters.delete(action)
                reject(new Error(C.TimedOutPrefix + action))
            }, this.timeoutMs)
            this.waiters.set(action, reply =>
            {
                clearTimeout(timer)
                resolve(reply)
            })
            socket.Send(JSON.stringify({ [C.ActionKey]: action, ...payload }))
        })
    }

    public Close(): void
    {
        this.socket?.Close()
        this.socket = undefined
    }

    private Dispatch(data: string): void
    {
        let parsed: unknown
        try
        {
            parsed = JSON.parse(data)
        }
        catch
        {
            return
        }
        if (typeof parsed !== 'object' || parsed === null)
        {
            return
        }
        const reply = parsed as Record<string, unknown>
        const action = reply[WsChannelClient.ActionKey]
        if (typeof action !== 'string')
        {
            return
        }
        const waiter = this.waiters.get(action)
        if (waiter !== undefined)
        {
            this.waiters.delete(action)
            waiter(reply)
        }
    }
}
