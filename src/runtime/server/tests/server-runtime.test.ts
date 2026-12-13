import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EnvStatus, EnvType, Template, type ApiAnswer } from '../../wire/wire-types.js'
import { OperatorApiClient } from '../operator-api-client.js'
import { LoopApiAnswers, type ILoopApi } from '../loop-api.js'
import { LazyOwnerApi, type IOwnerSession, type IOwnerSessionOpener } from '../lazy-owner-api.js'
import { ServerRuntime } from '../server-runtime.js'
import { WsChannelClient, type IWsSocket } from '../ws-channel-client.js'

interface RecordedCall
{
    method: string
    path: string
    body: unknown
}

class FakeOwnerSession implements IOwnerSession
{
    public readonly calls: RecordedCall[] = []
    public closed = false

    public constructor(private readonly answer: (method: string, path: string) => ApiAnswer)
    {
    }

    public async Call(method: string, path: string, body?: unknown): Promise<ApiAnswer>
    {
        this.calls.push({ method, path, body })
        return this.answer(method, path)
    }

    public async Close(): Promise<void>
    {
        this.closed = true
    }
}

class FakeOpener implements IOwnerSessionOpener
{
    public opened: { origin: string; email: string; password: string }[] = []

    public constructor(public readonly session: FakeOwnerSession)
    {
    }

    public async Open(origin: string, email: string, password: string): Promise<IOwnerSession>
    {
        this.opened.push({ origin, email, password })
        return this.session
    }
}

interface FetchRecord
{
    url: string
    init: RequestInit
}

class FakeFetch
{
    public readonly requests: FetchRecord[] = []

    public constructor(private readonly respond: (url: string, init: RequestInit) => Response)
    {
    }

    public readonly Fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> =>
    {
        this.requests.push({ url: String(url), init: init ?? {} })
        return this.respond(String(url), init ?? {})
    }
}

class FakeSocket implements IWsSocket
{
    public readonly sent: string[] = []
    public closed = false
    private messageHandler: ((data: string) => void) | undefined

    public async Open(): Promise<void>
    {
    }

    public Send(data: string): void
    {
        this.sent.push(data)
    }

    public OnMessage(handler: (data: string) => void): void
    {
        this.messageHandler = handler
    }

    public Close(): void
    {
        this.closed = true
    }

    public Receive(message: unknown): void
    {
        this.messageHandler?.(JSON.stringify(message))
    }
}

test('server_runtime_drives_environment_lifecycle_via_api', async () =>
{
    const session = new FakeOwnerSession((method, path) =>
    {
        if (method === 'POST' && path === '/tenant-api/environments')
        {
            return { status: 201, body: { name: 'e1', environmentId: 'e1', status: EnvStatus.Running } }
        }
        if (method === 'GET' && path.endsWith('/admin/security-model'))
        {
            return { status: 200, body: { businessUnits: [], users: [], teams: [], roleAssignments: [], profileAssignments: [], roleOverrides: [], profileOverrides: [] } }
        }
        if (method === 'DELETE')
        {
            return { status: 204, body: undefined }
        }
        return { status: 200, body: {} }
    })
    const opener = new FakeOpener(session)
    const runtime = new ServerRuntime('http://e2e.lvh.me:7100', { ownerOpener: opener })
    runtime.TenantOwner({ email: 'o@t.io', password: 'pw' })
    const envs = runtime.Environments()

    const created = await envs.Create('e1', Template.RuntimePostgres, EnvType.Runtime)
    assert.deepEqual(created, { name: 'e1', environmentId: 'e1', status: 'running' })
    await envs.AdminCreateAccount('e1', { email: 'r@t.io', principalId: 'r', password: 'p' })
    await envs.AdminGrantRole('e1', { subject: 'r', role: 'Viewer' })
    const model = await envs.AdminGetSecurityModel('e1')
    assert.deepEqual(model?.users, [])
    assert.equal(await envs.Delete('e1'), true)

    assert.deepEqual(opener.opened, [{ origin: 'http://e2e.lvh.me:7100', email: 'o@t.io', password: 'pw' }])
    assert.deepEqual(session.calls.map(c => c.method + ' ' + c.path), [
        'POST /tenant-api/environments',
        'POST /tenant-api/environments/e1/admin/accounts',
        'POST /tenant-api/environments/e1/admin/grants',
        'GET /tenant-api/environments/e1/admin/security-model',
        'DELETE /tenant-api/environments/e1',
    ])
    assert.deepEqual(session.calls[0]!.body, { name: 'e1', template: 'runtime-postgres', type: 'runtime' })
    assert.deepEqual(session.calls[2]!.body, { subject: 'r', role: 'Viewer' })
    await runtime.Close()
    assert.equal(session.closed, true)
})

test('environments: set security model wraps the body, catalog parses, absent delete answers false, failure names the operation', async () =>
{
    const session = new FakeOwnerSession((method, path) =>
    {
        if (path.endsWith('/security-catalog'))
        {
            return { status: 200, body: { roles: [], concepts: [], securedFields: [], profiles: [] } }
        }
        if (method === 'DELETE')
        {
            return { status: 404, body: undefined }
        }
        return { status: 409, body: { error: 'exists' } }
    })
    const runtime = new ServerRuntime('http://x', { ownerOpener: new FakeOpener(session) })
    runtime.TenantOwner({ email: 'o', password: 'p' })
    const envs = runtime.Environments()
    assert.deepEqual(await envs.AdminGetSecurityCatalog('e1'), { roles: [], concepts: [], securedFields: [], profiles: [] })
    assert.equal(await envs.Delete('gone'), false)
    await assert.rejects(envs.AdminSetSecurityModel('e1', { businessUnits: [], users: [], teams: [], roleAssignments: [], profileAssignments: [], roleOverrides: [], profileOverrides: [] }), /^Error: security setting write failed: status 409: exists$/)
    assert.deepEqual(session.calls[2]!.body, { securityModel: { businessUnits: [], users: [], teams: [], roleAssignments: [], profileAssignments: [], roleOverrides: [], profileOverrides: [] } })
    assert.equal(session.calls[2]!.method, 'PUT')
})

test('graphs: create and promote follow the tenant API routes and parse the promotion result', async () =>
{
    const session = new FakeOwnerSession((_m, path) => path.endsWith('/promote')
        ? { status: 200, body: { graphName: 'g', packageCount: 2, targetEnv: 'rt' } }
        : { status: 201, body: {} })
    const runtime = new ServerRuntime('http://x', { ownerOpener: new FakeOpener(session) })
    runtime.TenantOwner({ email: 'o', password: 'p' })
    const graphs = runtime.Graphs()
    await graphs.Create('dev env', 'g', 'desc')
    assert.deepEqual(await graphs.Promote('dev env', 'g', 'rt'), { graphName: 'g', packageCount: 2, targetEnv: 'rt' })
    assert.deepEqual(session.calls.map(c => c.method + ' ' + c.path), [
        'POST /tenant-api/environments/dev%20env/graphs',
        'POST /tenant-api/environments/dev%20env/graphs/g/promote',
    ])
    assert.deepEqual(session.calls[0]!.body, { name: 'g', description: 'desc' })
    assert.deepEqual(session.calls[1]!.body, { targetEnv: 'rt' })
})

test('Environments() before TenantOwner() fails with a clear message', () =>
{
    assert.throws(() => new ServerRuntime('http://x').Environments(), /TenantOwner/)
})

test('LazyOwnerApi signs in once on first use; Close never throws', async () =>
{
    const session = new FakeOwnerSession(() => ({ status: 200, body: {} }))
    const opener = new FakeOpener(session)
    const api: ILoopApi & { Close(): Promise<void> } = new LazyOwnerApi('http://o', 'e', 'p', opener)
    await api.Call('GET', '/a')
    await api.Call('GET', '/b')
    assert.equal(opener.opened.length, 1)
    const failing: IOwnerSessionOpener = { Open: async () => { throw new Error('no sign-in') } }
    const broken = new LazyOwnerApi('http://o', 'e', 'p', failing)
    await assert.rejects(broken.Call('GET', '/a'), /no sign-in/)
    await broken.Close()
})

test('LoopApiAnswers passes 2xx and names operation, status and server error otherwise', () =>
{
    const ok = { status: 201, body: {} }
    assert.equal(LoopApiAnswers.Require(ok, 'op'), ok)
    assert.throws(() => LoopApiAnswers.Require({ status: 500, body: undefined }, 'promote'), /^Error: promote failed: status 500$/)
})

test('OperatorApiClient logs in, then sends the cp_session cookie, method, path and JSON body', async () =>
{
    const fake = new FakeFetch((url, init) =>
    {
        if (url.endsWith('/api/login'))
        {
            const headers = new Headers()
            headers.append('set-cookie', 'cp_session=abc123; Path=/; HttpOnly')
            return new Response('{}', { status: 200, headers })
        }
        return new Response(JSON.stringify({ ok: init.method }), { status: 202 })
    })
    const client = new OperatorApiClient('http://op', fake.Fetch)
    await client.Login('op@x.io', 'secret')
    const answer = await client.Call('POST', '/api/things', { a: 1 })
    assert.deepEqual(answer, { status: 202, body: { ok: 'POST' } })
    const login = fake.requests[0]!
    assert.equal(login.url, 'http://op/api/login')
    assert.equal(login.init.method, 'POST')
    assert.equal(login.init.body, JSON.stringify({ email: 'op@x.io', password: 'secret' }))
    const call = fake.requests[1]!
    assert.equal(call.url, 'http://op/api/things')
    assert.equal((call.init.headers as Record<string, string>)['Cookie'], 'cp_session=abc123')
    assert.equal((call.init.headers as Record<string, string>)['Content-Type'], 'application/json')
    assert.equal(call.init.body, JSON.stringify({ a: 1 }))
})

test('OperatorApiClient login failure names only the status, never the password', async () =>
{
    const fake = new FakeFetch(() => new Response('no', { status: 401 }))
    await assert.rejects(new OperatorApiClient('http://op', fake.Fetch).Login('e', 'topsecret'), (err: Error) => err.message === 'operator login failed: status 401' && !err.message.includes('topsecret'))
})

test('OperatorApiClient.CallJson answers an array body; ParseObject rejects non-objects', async () =>
{
    const fake = new FakeFetch(() => new Response('[1,2]', { status: 200 }))
    const client = new OperatorApiClient('http://op', fake.Fetch)
    assert.deepEqual(await client.CallJson('GET', '/list'), { status: 200, json: [1, 2] })
    assert.equal((await client.Call('GET', '/list')).body, undefined)
    assert.equal(OperatorApiClient.ParseObject('nope'), undefined)
})

test('ServerRuntime.Operator() is an operator client on the backend base URL', async () =>
{
    const fake = new FakeFetch(() => new Response('{"x":1}', { status: 200 }))
    const runtime = new ServerRuntime('http://backend', { fetch: fake.Fetch })
    assert.deepEqual(await runtime.Operator().Call('GET', '/api/x'), { status: 200, body: { x: 1 } })
    assert.equal(fake.requests[0]!.url, 'http://backend/api/x')
})

test('WsChannelClient sends an action-keyed message and resolves with the matching reply', async () =>
{
    const socket = new FakeSocket()
    const client = new WsChannelClient('ws://backend/ws', () => socket)
    await client.Open()
    const pending = client.Request('ping', { n: 1 })
    assert.deepEqual(JSON.parse(socket.sent[0]!), { action: 'ping', n: 1 })
    socket.Receive({ action: 'other', v: 0 })
    socket.Receive({ action: 'ping', ok: true })
    assert.deepEqual(await pending, { action: 'ping', ok: true })
    client.Close()
    assert.equal(socket.closed, true)
})

test('WsChannelClient.Request times out when no reply with that action arrives', async () =>
{
    const socket = new FakeSocket()
    const client = new WsChannelClient('ws://backend/ws', () => socket, 20)
    await client.Open()
    await assert.rejects(client.Request('ping'), /timed out/)
})

class ServerSources
{
    private static readonly TestsDir = 'tests'
    private static readonly ImportPattern = /from\s+['"][^'"]*tenant-plane[^'"]*['"]|import\s*\(\s*['"][^'"]*tenant-plane/

    public static Files(dir: string): string[]
    {
        const S = ServerSources
        return readdirSync(dir, { withFileTypes: true }).flatMap(e =>
            e.isDirectory() ? (e.name === S.TestsDir ? [] : S.Files(join(dir, e.name))) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [])
    }

    public static Offenders(dir: string): string[]
    {
        return ServerSources.Files(dir).filter(f => ServerSources.ImportPattern.test(readFileSync(f, 'utf8')))
    }
}

test('src/runtime/server imports nothing from the tenant-plane package (recursive, real imports only)', () =>
{
    assert.deepEqual(ServerSources.Offenders(join(dirname(fileURLToPath(import.meta.url)), '..')), [])
    assert.ok(ServerSources.Files(join(dirname(fileURLToPath(import.meta.url)), '..')).length >= 7)
})

test('WsChannelClient rejects a concurrent same-action request; Close rejects pending ones and clears timers', async () =>
{
    const socket = new FakeSocket()
    const client = new WsChannelClient('ws://b/ws', () => socket, 60_000)
    await client.Open()
    const first = client.Request('ping')
    await assert.rejects(client.Request('ping'), /already has a request in flight for: ping/)
    const closed = assert.rejects(first, /closed while waiting for: ping/)
    client.Close()
    await closed
    assert.equal(socket.closed, true)
})

test('TenantOwner twice throws instead of leaking the first session', () =>
{
    const runtime = new ServerRuntime('http://x', { ownerOpener: new FakeOpener(new FakeOwnerSession(() => ({ status: 200, body: {} }))) })
    runtime.TenantOwner({ email: 'a', password: 'b' })
    assert.throws(() => runtime.TenantOwner({ email: 'a', password: 'b' }), /already called/)
})

test('TenantOwner credentials origin overrides the base URL', async () =>
{
    const opener = new FakeOpener(new FakeOwnerSession(() => ({ status: 200, body: {} })))
    const runtime = new ServerRuntime('http://base', { ownerOpener: opener })
    await runtime.TenantOwner({ email: 'a', password: 'b', origin: 'http://tenant.lvh.me' }).Call('GET', '/x')
    assert.equal(opener.opened[0]!.origin, 'http://tenant.lvh.me')
})

test('WsChannel maps http to ws and https to wss', () =>
{
    const urls: string[] = []
    const factory = (u: string): IWsSocket => { urls.push(u); return new FakeSocket() }
    void new ServerRuntime('http://h:1', { wsFactory: factory }).WsChannel('/a').Open()
    void new ServerRuntime('https://h', { wsFactory: factory }).WsChannel('/b').Open()
    assert.deepEqual(urls, ['ws://h:1/a', 'wss://h/b'])
})

test('AdminSetSecurityModel succeeds on 2xx; AdminGetSecurityCatalog fails when the body is missing', async () =>
{
    const session = new FakeOwnerSession(method => method === 'PUT' ? { status: 200, body: {} } : { status: 200, body: undefined })
    const runtime = new ServerRuntime('http://x', { ownerOpener: new FakeOpener(session) })
    runtime.TenantOwner({ email: 'a', password: 'b' })
    const envs = runtime.Environments()
    await envs.AdminSetSecurityModel('e', { businessUnits: [], users: [], teams: [], roleAssignments: [], profileAssignments: [], roleOverrides: [], profileOverrides: [] })
    await assert.rejects(envs.AdminGetSecurityCatalog('e'), /security catalog read answered without a body/)
})
