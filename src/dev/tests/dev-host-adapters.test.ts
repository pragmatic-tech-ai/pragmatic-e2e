import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CabinetPlacementClient, KindCliRunner, OperatorHostAgentClient, type IAccountPages, type IHostRouteApi } from '../dev-host-adapters.js'
import type { IJourneyPage } from '../../journey/drivers/journey-page.js'
import type { IExecFile } from '@pragmatic-tech-ai/pragmatic-kube'
import { HostedClusters } from '../../journey/live/hosted-cluster.js'
import { Waiter } from '../../journey/waiter.js'

class FakePage
{
    public readonly Posts: { Op: string; Body: unknown }[] = []

    public constructor(private readonly answers: Record<string, unknown>)
    {
    }

    public async PostJson(op: string, body: unknown): Promise<unknown>
    {
        this.Posts.push({ Op: op, Body: body })
        return this.answers[op]
    }
}

class AdapterFx
{
    public static readonly Account = '/api/cabinet/account'
    public static readonly Start = '/api/cabinet/start-enrolment'
    public static readonly List = '/api/cabinet/list-hives'

    public static Client(page: FakePage): CabinetPlacementClient
    {
        const pages: IAccountPages = { AccountPage: async () => page as unknown as IJourneyPage }
        return new CabinetPlacementClient(pages, 'Acme Customer', undefined as unknown as HostedClusters, new Waiter())
    }
}

describe('CabinetPlacementClient', () =>
{
    it('starts a Hosted enrolment for the tenant through the cabinet operations the cabinet client calls', async () =>
    {
        const page = new FakePage({ [AdapterFx.Account]: { Client: { ClientId: 'c1' } }, [AdapterFx.Start]: { PlacementId: 'plc1' } })
        assert.equal(await AdapterFx.Client(page).StartHosted('acme'), 'plc1')
        assert.deepEqual(page.Posts, [
            { Op: AdapterFx.Account, Body: {} },
            { Op: AdapterFx.Start, Body: { ClientId: 'c1', TenantId: 'acme', Level: 'hosted' } },
        ])
    })

    it('reads list-hives as { Hives: [...] } and refuses an answer without a placement id', async () =>
    {
        const page = new FakePage({ [AdapterFx.Account]: { Client: { ClientId: 'c1' } }, [AdapterFx.List]: { Hives: [{ HiveId: 'hv1', Level: 'hosted', Health: 'healthy' }] }, [AdapterFx.Start]: {} })
        const client = AdapterFx.Client(page)
        assert.deepEqual(await client.ListHives(), [{ HiveId: 'hv1', Level: 'hosted', Health: 'healthy' }])
        await assert.rejects(client.StartHosted('acme'), /placement id/)
    })
})

describe('OperatorHostAgentClient', () =>
{
    it('issues a code with the operator signed in from the password file, and maps the host rows', async () =>
    {
        const folder = mkdtempSync(join(tmpdir(), 'dev-host-op-'))
        try
        {
            const passwordFile = join(folder, 'pw')
            writeFileSync(passwordFile, 'secret-pw\n')
            const logins: string[][] = []
            const api: IHostRouteApi = {
                Login: async (email, password) => { logins.push([email, password]) },
                Call: async () => ({ status: 201, body: { code: 'abc' } }),
                CallJson: async () => ({ status: 200, json: [{ id: 'h1', machine: 'dev-host', lastReportAt: null, freeSlots: 0, health: null }] }),
            }
            const client = new OperatorHostAgentClient(api, 'op@t.io', passwordFile)
            assert.equal(await client.IssueEnrolmentCode(), 'abc')
            assert.deepEqual(await client.ListHosts(), [{ Id: 'h1', Machine: 'dev-host', LastReportAt: null, FreeSlots: 0, Health: null }])
            assert.deepEqual(logins, [['op@t.io', 'secret-pw']], 'one sign-in for both calls')
        }
        finally
        {
            rmSync(folder, { recursive: true, force: true })
        }
    })
})

describe('KindCliRunner', () =>
{
    it('lists clusters from `kind get clusters` and deletes one by name', async () =>
    {
        const calls: string[] = []
        const exec: IExecFile = { Run: async (file, args) => { calls.push([file, ...args].join(' ')); return { stdout: 'a\r\nb\n', stderr: '' } } }
        const kind = new KindCliRunner(exec)
        assert.deepEqual(await kind.ListClusters(), ['a', 'b'])
        await kind.DeleteCluster('b')
        assert.deepEqual(calls, ['kind get clusters', 'kind delete cluster --name b'])
    })
})
