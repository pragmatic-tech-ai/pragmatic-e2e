import { createServer } from 'node:net'

/** Finds a free local TCP port at or above a floor, by trying to bind each candidate on loopback. */
export class FreePortFinder
{
    private static readonly Host = '127.0.0.1'
    private static readonly ErrorEvent = 'error'
    private static readonly ScanSpan = 4000
    private static readonly ExhaustedPrefix = 'no free port in range '
    private static readonly RangeSeparator = '-'

    public constructor(private readonly floor: number)
    {
    }

    public async Allocate(): Promise<number>
    {
        const limit = this.floor + FreePortFinder.ScanSpan
        for (let port = this.floor; port < limit; port++)
        {
            if (await FreePortFinder.IsFree(port))
            {
                return port
            }
        }
        throw new Error(FreePortFinder.ExhaustedPrefix + String(this.floor) + FreePortFinder.RangeSeparator + String(limit - 1))
    }

    private static IsFree(port: number): Promise<boolean>
    {
        return new Promise(resolve =>
        {
            const server = createServer()
            server.once(FreePortFinder.ErrorEvent, () => resolve(false))
            server.listen(port, FreePortFinder.Host, () => server.close(() => resolve(true)))
        })
    }
}
