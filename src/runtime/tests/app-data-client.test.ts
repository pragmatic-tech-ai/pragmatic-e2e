import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { AppWriteOpKind, AppWriteStatus, type AppWriteOpDto, type AppWriteResultDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import { AppDataClient, AppDataDeniedError, type IAppDataConnection } from '../server/app-data-client.js'

class T
{
    public static readonly Env = 'acme-run'
    public static readonly WsUrl = 'wss://acme.example.test/?environment=env-1'
    public static readonly Token = 'account-secret-token'
    public static readonly Concept = 'Note'
    public static readonly Cypher = 'MATCH (n:Note) RETURN n.title'
}

class Rig
{
    public readonly Connected: { url: string; token: string }[] = []
    public readonly Writes: AppWriteOpDto[][] = []
    public readonly Queries: { cypher: string; modelId?: string }[] = []
    public Closed = 0
    public WriteStatus: AppWriteStatus = AppWriteStatus.Applied
    public ReadError: Error | undefined
    public CloseThrows = false
    public Rows: unknown[][] = [['hello']]

    public Client(token: string = T.Token): AppDataClient
    {
        return new AppDataClient(T.WsUrl, () => token, async (url, tok): Promise<IAppDataConnection> =>
        {
            this.Connected.push({ url, token: tok })
            return {
                Write: async (ops): Promise<AppWriteResultDto> =>
                {
                    this.Writes.push(ops)
                    return { results: ops.map(() => ({ status: this.WriteStatus, id: 'n1', reason: this.WriteStatus === AppWriteStatus.Denied ? 'no role' : undefined })) }
                },
                Query: async (cypher, modelId) =>
                {
                    this.Queries.push({ cypher, modelId })
                    if (this.ReadError !== undefined)
                    {
                        throw this.ReadError
                    }
                    return { columns: ['n.title'], rows: this.Rows as never }
                },
                Close: async () =>
                {
                    this.Closed++
                    if (this.CloseThrows)
                    {
                        throw new Error('close boom')
                    }
                },
            }
        })
    }
}

describe('AppDataClient', () =>
{
    it('creates, updates and deletes through WriteAppData with the account token, closing each time', async () =>
    {
        const rig = new Rig()
        const client = rig.Client()
        const id = await client.Create(T.Env, T.Concept, { title: 'a' })
        await client.Update(T.Env, T.Concept, id, { title: 'b' })
        await client.Delete(T.Env, T.Concept, id)
        assert.equal(id, 'n1')
        assert.deepEqual(rig.Writes.map(w => w[0]!.op), [AppWriteOpKind.Create, AppWriteOpKind.Update, AppWriteOpKind.Delete])
        assert.deepEqual(rig.Writes[0]![0], { op: AppWriteOpKind.Create, concept: T.Concept, fields: { title: 'a' } })
        assert.equal(rig.Writes[1]![0]!.id, 'n1')
        assert.ok(rig.Connected.every(c => c.token === T.Token && c.url === T.WsUrl))
        assert.equal(rig.Closed, 3)
    })

    it('reads rows through a Cypher query', async () =>
    {
        const rig = new Rig()
        const result = await rig.Client().Read(T.Env, T.Cypher, 'model-1')
        assert.deepEqual(result.rows, [['hello']])
        assert.deepEqual(rig.Queries, [{ cypher: T.Cypher, modelId: 'model-1' }])
        assert.equal(rig.Closed, 1)
    })

    it('surfaces a denied write as a typed AppDataDeniedError and still closes', async () =>
    {
        const rig = new Rig()
        rig.WriteStatus = AppWriteStatus.Denied
        await assert.rejects(rig.Client().Create(T.Env, T.Concept, {}), (e: unknown) => e instanceof AppDataDeniedError && /no role/.test(e.message))
        assert.equal(rig.Closed, 1)
    })

    it('surfaces a non-denied failure as a plain error, not a denial', async () =>
    {
        const rig = new Rig()
        rig.WriteStatus = AppWriteStatus.Invalid
        await assert.rejects(rig.Client().Create(T.Env, T.Concept, {}), (e: unknown) => e instanceof Error && !(e instanceof AppDataDeniedError))
    })

    it('maps an authorization read error to AppDataDeniedError and closes', async () =>
    {
        const rig = new Rig()
        rig.ReadError = new Error('permission denied for concept Note')
        await assert.rejects(rig.Client().Read(T.Env, T.Cypher), AppDataDeniedError)
        assert.equal(rig.Closed, 1)
    })

    it('rethrows an unrelated read error unchanged', async () =>
    {
        const rig = new Rig()
        rig.ReadError = new Error('socket reset')
        await assert.rejects(rig.Client().Read(T.Env, T.Cypher), (e: unknown) => e instanceof Error && !(e instanceof AppDataDeniedError))
    })

    it('a throwing Close does not mask the real error', async () =>
    {
        const rig = new Rig()
        rig.CloseThrows = true
        rig.WriteStatus = AppWriteStatus.Denied
        await assert.rejects(rig.Client().Create(T.Env, T.Concept, {}), (e: unknown) => e instanceof AppDataDeniedError && !/close boom/.test(e.message))
        assert.equal(rig.Closed, 1)
    })

    it('never puts the bearer token in a failure message', async () =>
    {
        const rig = new Rig()
        rig.WriteStatus = AppWriteStatus.Failed
        await assert.rejects(rig.Client().Create(T.Env, T.Concept, {}), (e: unknown) => e instanceof Error && !e.message.includes(T.Token))
        rig.ReadError = new Error('permission denied')
        await assert.rejects(rig.Client().Read(T.Env, T.Cypher), (e: unknown) => e instanceof Error && !e.message.includes(T.Token))
    })
})
