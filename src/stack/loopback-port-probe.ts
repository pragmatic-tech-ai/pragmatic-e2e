import { createServer } from 'node:net'

/** Whether a loopback port is free: a bind attempt on it (the live-loop and dev stacks refuse to start over a console already listening). */
export class LoopbackPortProbe
{
    private static readonly Loopback = '127.0.0.1'
    private static readonly ErrorEvent = 'error'

    /** True when nothing holds `port` on loopback now. */
    public Free(port: number): Promise<boolean>
    {
        const P = LoopbackPortProbe
        return new Promise(done =>
        {
            const server = createServer()
            server.once(P.ErrorEvent, () => done(false))
            server.listen(port, P.Loopback, () => server.close(() => done(true)))
        })
    }
}
