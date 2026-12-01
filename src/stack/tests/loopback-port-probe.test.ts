import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { describe, it } from 'node:test'
import { LoopbackPortProbe } from '../loopback-port-probe.js'

describe('LoopbackPortProbe', () =>
{
    it('reports a held port as busy and a released one as free', async () =>
    {
        const holder = createServer()
        await new Promise<void>(done => holder.listen(0, '127.0.0.1', done))
        const port = (holder.address() as { port: number }).port
        const probe = new LoopbackPortProbe()
        assert.equal(await probe.Free(port), false)
        await new Promise<void>(done => holder.close(() => done()))
        assert.equal(await probe.Free(port), true)
    })
})
