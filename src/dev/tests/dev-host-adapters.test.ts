import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KindCliRunner, LocalConsolePlacementClient, OperatorHostAgentClient, OperatorReleaseCatalogue, type IHostRouteApi } from '../dev-host-adapters.js'
import { LocalCentralLogin } from '../local-central-login.js'
import type { ICentralLoginTokens } from '../dev-host.js'
import { CustomerApiLink } from '@pragmatic-tech-ai/pragmatic-customer-api-contract'
import { RepositoryRoots } from '../../stack/repository-roots.js'
import { CentralLoginTokenVerifier } from '@pragmatic-tech-ai/pragmatic-identity-source-pragmatic'
import type { IExecFile } from '@pragmatic-tech-ai/pragmatic-kube'
import { HostedClusters } from '../../journey/live/hosted-cluster.js'
import { Waiter } from '../../journey/waiter.js'

/** Records every request the customer-API client posts and answers each operation from `answers`. */
class FakePost
{
    public readonly Requests: { Url: string; Headers: Record<string, string>; Body: Record<string, unknown> }[] = []

    public constructor(private readonly answers: Record<string, unknown>, private readonly status: number = 200)
    {
    }

    public Post = async (url: string, init: RequestInit): Promise<Response> =>
    {
        this.Requests.push({ Url: url, Headers: init.headers as Record<string, string>, Body: JSON.parse(String(init.body)) as Record<string, unknown> })
        const operation = url.slice(url.lastIndexOf('/') + 1)
        return new Response(JSON.stringify(this.status === 200 ? this.answers[operation] ?? {} : { code: 'not-signed-in' }), { status: this.status })
    }
}

class AdapterFx
{
    public static readonly Base = 'http://127.0.0.1:7002'
    public static readonly Prefix = 'http://127.0.0.1:7002/internal/customer/v1/'
    public static readonly Secret = 'a'.repeat(64)
    public static Folder = ''

    public static Client(fake: FakePost): LocalConsolePlacementClient
    {
        const tokens: ICentralLoginTokens = { MintAdminToken: async (subject, email) => 'token-for-' + subject + '-' + email }
        return new LocalConsolePlacementClient(AdapterFx.Base, join(AdapterFx.Folder, 'customer-api-secret'), tokens, { Subject: 'admin-sub', Email: 'admin@e2e.test' }, 'e2e-client',
            undefined as unknown as HostedClusters, new Waiter(), fake.Post)
    }
}

before(() =>
{
    AdapterFx.Folder = mkdtempSync(join(tmpdir(), 'dev-host-adapters-'))
    writeFileSync(join(AdapterFx.Folder, 'customer-api-secret'), AdapterFx.Secret)
})

after(() => rmSync(AdapterFx.Folder, { recursive: true, force: true }))

describe('LocalConsolePlacementClient', () =>
{
    it('creates the missing tenant, then starts a Hosted enrolment, only against the local console\'s internal customer API', async () =>
    {
        const fake = new FakePost({ 'list-tenants': { Tenants: [] }, 'start-enrolment': { PlacementId: 'plc1' } })
        assert.equal(await AdapterFx.Client(fake).StartHosted('e2e'), 'plc1')
        assert.deepEqual(fake.Requests.map(request => request.Url), [AdapterFx.Prefix + 'list-tenants', AdapterFx.Prefix + 'create-tenant', AdapterFx.Prefix + 'start-enrolment'])
        assert.deepEqual(fake.Requests[1]!.Body, { ClientId: 'e2e-client', TenantId: 'e2e', DisplayName: 'e2e' })
        assert.deepEqual(fake.Requests[2]!.Body, { ClientId: 'e2e-client', TenantId: 'e2e', Level: 'hosted' })
        for (const request of fake.Requests)
        {
            assert.ok(request.Url.startsWith(AdapterFx.Base + '/'), 'the local console only')
            assert.ok(!request.Url.includes('pragmatic-tech.ai'))
            assert.equal(request.Headers['authorization'], CustomerApiLink.CredentialFromSecret(Buffer.from(AdapterFx.Secret)).AuthorizationValue(), 'the link bearer')
            assert.equal(request.Headers['x-pragmatic-customer-token'], 'token-for-admin-sub-admin@e2e.test', 'the customer admin\'s central-login token')
        }
    })

    it('does not create a tenant the client already has', async () =>
    {
        const fake = new FakePost({ 'list-tenants': { Tenants: [{ TenantId: 'e2e' }] }, 'start-enrolment': { PlacementId: 'plc2' } })
        await AdapterFx.Client(fake).StartHosted('e2e')
        assert.deepEqual(fake.Requests.map(request => request.Url.slice(AdapterFx.Prefix.length)), ['list-tenants', 'start-enrolment'])
    })

    it('reads list-hives as { Hives: [...] }, and refuses an answer without a placement id or a refused call, naming the status and code', async () =>
    {
        const lists = new FakePost({ 'list-hives': { Hives: [{ HiveId: 'hv1', Level: 'hosted', Health: 'healthy' }] } })
        assert.deepEqual(await AdapterFx.Client(lists).ListHives(), [{ HiveId: 'hv1', Level: 'hosted', Health: 'healthy' }])
        assert.deepEqual(lists.Requests[0]!.Body, { ClientId: 'e2e-client', TenantId: null })
        await assert.rejects(AdapterFx.Client(new FakePost({ 'list-tenants': { Tenants: [{ TenantId: 'e2e' }] }, 'start-enrolment': {} })).StartHosted('e2e'), /placement id/)
        await assert.rejects(AdapterFx.Client(new FakePost({}, 401)).ListHives(), /list-hives answered status 401: not-signed-in/)
    })
})

describe('LocalCentralLogin', () =>
{
    it('serves an https issuer whose tokens the console\'s own verifier accepts, over the CA it is configured with, and nobody else\'s', async () =>
    {
        const folder = mkdtempSync(join(tmpdir(), 'central-login-'))
        const central = new LocalCentralLogin(folder)
        try
        {
            const endpoint = await central.Start()
            assert.equal(endpoint.Issuer, 'https://localhost:7004/realms/central')
            const verifier = new CentralLoginTokenVerifier({ Issuer: endpoint.Issuer, Audience: endpoint.Audience, CaBundleFile: endpoint.CaFile })
            const principal = await verifier.Verify(await central.MintAdminToken('admin-sub', 'admin@e2e.test'))
            assert.equal(principal?.Subject, 'admin-sub')
            assert.equal(principal?.Email, 'admin@e2e.test')
            assert.equal(principal?.Issuer, endpoint.Issuer)
        }
        finally
        {
            await central.Close()
            rmSync(folder, { recursive: true, force: true })
        }
    })
})

describe('the dev host is hermetic', () =>
{
    it('no source of the dev host or the live-loop stack names a platform host', () =>
    {
        for (const file of ['dev/dev-host.ts', 'dev/dev-host-adapters.ts', 'dev/local-central-login.ts', 'live-loop/live-loop-stack.ts'])
        {
            const text = readFileSync(join(RepositoryRoots.OwnRoot, 'src', file), 'utf8')
            const code = text.split('\n').filter(line => !line.trimStart().startsWith('*') && !line.trimStart().startsWith('/*') && !line.trimStart().startsWith('//')).join('\n')
            assert.ok(!code.includes('pragmatic-tech.ai'), file)
            assert.ok(!code.includes('journey-config') && !code.includes('JourneyConfig') && !code.includes('cabinet-page'), file)
        }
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

describe('OperatorReleaseCatalogue', () =>
{
    it('signs in from the password file and POSTs the refresh route', async () =>
    {
        const folder = mkdtempSync(join(tmpdir(), 'dev-host-rel-'))
        try
        {
            const passwordFile = join(folder, 'pw')
            writeFileSync(passwordFile, 'secret-pw\n')
            const calls: string[] = []
            const logins: string[][] = []
            const api: IHostRouteApi = {
                Login: async (email, password) => { logins.push([email, password]) },
                Call: async (method, path) => { calls.push(method + ' ' + path); return { status: 200, body: {} } },
                CallJson: async () => ({ status: 200, json: undefined }),
            }
            await new OperatorReleaseCatalogue(api, 'op@t.io', passwordFile).Refresh()
            assert.deepEqual(logins, [['op@t.io', 'secret-pw']])
            assert.deepEqual(calls, ['POST /api/releases/refresh'])
        }
        finally
        {
            rmSync(folder, { recursive: true, force: true })
        }
    })

    it('fails, naming the catalogue and the credential setting, when the refresh answers 409', async () =>
    {
        const folder = mkdtempSync(join(tmpdir(), 'dev-host-rel-'))
        try
        {
            const passwordFile = join(folder, 'pw')
            writeFileSync(passwordFile, 'secret-pw\n')
            const api: IHostRouteApi = {
                Login: async () => {},
                Call: async () => ({ status: 409, body: {} }),
                CallJson: async () => ({ status: 409, json: undefined }),
            }
            await assert.rejects(new OperatorReleaseCatalogue(api, 'op@t.io', passwordFile).Refresh(), /release catalogue.*status 409.*PRAGMATIC_RELEASE_CREDENTIAL_FILE/s)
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

    it('WithHostsBlock inserts a CoreDNS hosts block (gateway -> hostname, fallthrough) at the top of the server block', () =>
    {
        const corefile = '.:53 {\n    errors\n    ready\n    forward . /etc/resolv.conf\n}\n'
        const patched = KindCliRunner.WithHostsBlock(corefile, '172.19.0.1', 'host.docker.internal')
        assert.match(patched, /\.:53 \{\n    hosts \{\n        172\.19\.0\.1 host\.docker\.internal\n        fallthrough\n    \}\n    errors/)
    })

    it('MapHostToGateway exports the kubeconfig, patches CoreDNS with the kind gateway, and restarts it; a no-op when already mapped', async () =>
    {
        const corefileNoMap = '.:53 {\n    ready\n    forward . /etc/resolv.conf\n}\n'
        const gatewayOut = 'fc00:f853:ccd:e793::1\n172.19.0.1\n'
        const run = (stdoutFor: (file: string, args: readonly string[]) => string, log: string[]): IExecFile => ({
            Run: async (file, args) =>
            {
                log.push([file, ...args].join(' '))
                return { stdout: stdoutFor(file, args), stderr: '' }
            },
        })
        const log1: string[] = []
        await new KindCliRunner(run((file, args) => file === 'docker' ? gatewayOut : (args.includes('get') ? corefileNoMap : ''), log1)).MapHostToGateway('pragmatic-hosted-x', 'host.docker.internal')
        assert.ok(log1.some(c => c.startsWith('kind export kubeconfig --name pragmatic-hosted-x')))
        const patch = log1.find(c => c.includes('patch configmap coredns'))!
        assert.ok(patch.includes('--context kind-pragmatic-hosted-x') && patch.includes('172.19.0.1 host.docker.internal'), 'patch carries the context and the hosts mapping')
        assert.ok(log1.some(c => c.includes('rollout restart deployment/coredns')))

        const log2: string[] = []
        await new KindCliRunner(run((file, args) => file === 'docker' ? gatewayOut : (args.includes('get') ? '.:53 {\n    hosts {\n        1.2.3.4 host.docker.internal\n    }\n}\n' : ''), log2)).MapHostToGateway('pragmatic-hosted-x', 'host.docker.internal')
        assert.ok(!log2.some(c => c.includes('patch configmap')), 'already mapped: no patch')
    })
})
