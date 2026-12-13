import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { CypherAppDeployParamsDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import { DeployClient, type IDeployConnection } from '../server/deploy-client.js'
import type { ILoopApi } from '../server/loop-api.js'
import type { ApiAnswer } from '../wire/wire-types.js'

class T
{
    public static readonly Env = 'acme-run'
    public static readonly WsUrl = 'wss://acme.example.test/?environment=env-1'
    public static readonly Secret = 'deploy-secret-token'
    public static readonly Params = { packages: [], uiBundle: [], manifest: {} } as unknown as CypherAppDeployParamsDto
}

class Rig
{
    public readonly Calls: { method: string; path: string; body?: unknown }[] = []
    public readonly Connected: { url: string; token: string }[] = []
    public readonly Deployed: CypherAppDeployParamsDto[] = []
    public Closed = 0
    public DeployStatus: string = 'applied'
    public TokenStatus = 201
    public CloseThrows = false

    public Client(): DeployClient
    {
        const owner: ILoopApi = {
            Call: async (method: string, path: string, body?: unknown): Promise<ApiAnswer> =>
            {
                this.Calls.push({ method, path, body })
                if (path.endsWith('/tokens'))
                {
                    return { status: this.TokenStatus, body: { token: T.Secret } }
                }
                return { status: 200, body: { ok: true } }
            },
        }
        const connect = async (url: string, token: string): Promise<IDeployConnection> =>
        {
            this.Connected.push({ url, token })
            return {
                Deploy: async p =>
                {
                    this.Deployed.push(p)
                    return { status: this.DeployStatus, reason: 'nope' }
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
        }
        return new DeployClient(owner, T.WsUrl, connect)
    }
}

describe('DeployClient', () =>
{
    it('grants the deployer, mints a deploy-scoped token over the tenant API, then deploys over the runtime socket', async () =>
    {
        const rig = new Rig()
        await rig.Client().Deploy(T.Env, T.Params)
        assert.equal(rig.Calls.length, 2)
        assert.equal(rig.Calls[0].method, 'POST')
        assert.equal(rig.Calls[0].path, '/tenant-api/environments/acme-run/admin/grants')
        assert.deepEqual(rig.Calls[0].body, { subject: 'deployer', role: 'Admin', resourceKind: 'Realm', resourcePath: [] })
        assert.equal(rig.Calls[1].path, '/tenant-api/environments/acme-run/admin/tokens')
        assert.deepEqual(rig.Calls[1].body, { principalId: 'deployer', scopes: ['application-deploy'], expiresInSeconds: 900 })
        assert.deepEqual(rig.Connected, [{ url: T.WsUrl, token: T.Secret }])
        assert.deepEqual(rig.Deployed, [T.Params])
        assert.equal(rig.Closed, 1)
    })

    it('throws on a non-applied outcome, closes the connection, and never echoes the token', async () =>
    {
        const rig = new Rig()
        rig.DeployStatus = 'denied'
        await assert.rejects(() => rig.Client().Deploy(T.Env, T.Params), (e: Error) => /denied/.test(e.message) && /nope/.test(e.message) && !e.message.includes(T.Secret))
        assert.equal(rig.Closed, 1)
    })

    it('does not let a throwing Close mask the deploy failure, nor fail a successful deploy', async () =>
    {
        const rig = new Rig()
        rig.CloseThrows = true
        rig.DeployStatus = 'denied'
        await assert.rejects(() => rig.Client().Deploy(T.Env, T.Params), /denied/)
        rig.DeployStatus = 'applied'
        await rig.Client().Deploy(T.Env, T.Params)
    })

    it('fails when the token mint is refused, without connecting', async () =>
    {
        const rig = new Rig()
        rig.TokenStatus = 403
        await assert.rejects(() => rig.Client().Deploy(T.Env, T.Params), /deploy token mint failed/)
        assert.equal(rig.Connected.length, 0)
    })
})
