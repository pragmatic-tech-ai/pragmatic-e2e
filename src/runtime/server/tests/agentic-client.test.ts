import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AgenticClient } from '../agentic-client.js'

interface Seen
{
    method: string
    url: string
    headers: Record<string, string>
    body: string | undefined
}

class FakeConsole
{
    public static readonly Base = 'http://platform.test'
    public static readonly Bearer = 'svc-token'
    public static readonly Action = 'tenant.environment.create'
    public static readonly ApprovalId = 'appr-1'
    public readonly seen: Seen[] = []

    public readonly Fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> =>
    {
        const method = init?.method ?? 'GET'
        const headers = (init?.headers ?? {}) as Record<string, string>
        this.seen.push({ method, url: String(url), headers, body: init?.body as string | undefined })
        if (String(url).endsWith('/api/automation/actions'))
        {
            return new Response(JSON.stringify({ actions: [{ action: FakeConsole.Action, method: 'POST', pattern: '/api/tenants/:tenant/environments', ceiling: 'supervised', level: 'supervised' }] }), { status: 200 })
        }
        if (headers['Pragmatic-Approval'] === FakeConsole.ApprovalId)
        {
            return new Response(JSON.stringify({ id: 'env-9' }), { status: 200 })
        }
        return new Response(JSON.stringify({ approval: { id: FakeConsole.ApprovalId, status: 'pending', action: FakeConsole.Action, expiresAt: '2026-12-14T00:00:00Z', link: 'http://platform.test/?approval=appr-1' } }), { status: 202 })
    }
}

test('test_agentic_client_invokes_action_and_reports_queued_outcome', async () =>
{
    const fake = new FakeConsole()
    const client = new AgenticClient({ platform: FakeConsole.Base }, FakeConsole.Bearer, fake.Fetch)
    const queued = await client.Invoke('platform', FakeConsole.Action, { tenant: 't1' }, { name: 'dev' })
    assert.equal(queued.status, 'queued')
    assert.equal(queued.approval?.id, FakeConsole.ApprovalId)
    assert.equal(queued.approval?.action, FakeConsole.Action)
    assert.equal(queued.approval?.link, 'http://platform.test/?approval=appr-1')
    const post = fake.seen[fake.seen.length - 1] as Seen
    assert.equal(post.method, 'POST')
    assert.equal(post.url, 'http://platform.test/api/tenants/t1/environments')
    assert.equal(post.headers['Authorization'], 'Bearer svc-token')
    assert.equal(post.headers['Pragmatic-Approval'], undefined)
    assert.deepEqual(JSON.parse(post.body as string), { name: 'dev' })
})

test('Invoke with an approval id redeems: sends the Pragmatic-Approval header and parses the 200 result', async () =>
{
    const fake = new FakeConsole()
    const client = new AgenticClient({ platform: FakeConsole.Base }, FakeConsole.Bearer, fake.Fetch)
    const done = await client.Invoke('platform', FakeConsole.Action, { tenant: 't1' }, { name: 'dev' }, FakeConsole.ApprovalId)
    assert.equal(done.status, 'executed')
    assert.deepEqual(done.result, { id: 'env-9' })
    assert.equal((fake.seen[fake.seen.length - 1] as Seen).headers['Pragmatic-Approval'], FakeConsole.ApprovalId)
})

test('Invoke rejects an unknown console, an unknown action and a missing path param; reads the catalogue once', async () =>
{
    const fake = new FakeConsole()
    const client = new AgenticClient({ platform: FakeConsole.Base }, FakeConsole.Bearer, fake.Fetch)
    await assert.rejects(() => client.Invoke('nope', FakeConsole.Action), /unknown console/)
    await assert.rejects(() => client.Invoke('platform', 'tenant.x.y'), /unknown action/)
    await assert.rejects(() => client.Invoke('platform', FakeConsole.Action, {}), /missing path param/)
    assert.equal(fake.seen.filter(s => s.url.endsWith('/actions')).length, 1)
})

test('Invoke surfaces a refusal (403) as an error carrying the status, never the bearer', async () =>
{
    const refuse = async (url: string | URL | Request): Promise<Response> => String(url).endsWith('/actions')
        ? new Response(JSON.stringify({ actions: [{ action: 'a.b.c', method: 'GET', pattern: '/x', ceiling: 'none', level: 'none' }] }), { status: 200 })
        : new Response(JSON.stringify({ error: 'automation_forbidden' }), { status: 403 })
    const client = new AgenticClient({ platform: FakeConsole.Base }, FakeConsole.Bearer, refuse)
    await assert.rejects(() => client.Invoke('platform', 'a.b.c'), (e: Error) => /403/.test(e.message) && /automation_forbidden/.test(e.message) && !e.message.includes(FakeConsole.Bearer))
})

class CatalogueFetch
{
    public catalogueCalls = 0

    public constructor(private readonly catalogue: () => Response, private readonly action: () => Response)
    {
    }

    public readonly Fetch = async (url: string | URL | Request): Promise<Response> =>
    {
        if (String(url).endsWith('/actions'))
        {
            this.catalogueCalls++
            return this.catalogue()
        }
        return this.action()
    }
}

class Catalogues
{
    public static Good(): Response
    {
        return new Response(JSON.stringify({ actions: [{ action: 'a.b.c', method: 'POST', pattern: '/x' }, { action: 'bad.entry.x' }] }), { status: 200 })
    }
}

test('a non-2xx answer with an empty body throws with the status only', async () =>
{
    const f = new CatalogueFetch(Catalogues.Good, () => new Response('', { status: 500 }))
    const client = new AgenticClient({ platform: FakeConsole.Base }, FakeConsole.Bearer, f.Fetch)
    await assert.rejects(() => client.Invoke('platform', 'a.b.c'), (e: Error) => e.message === 'a.b.c failed: status 500')
})

test('a 202 without an approval is rejected as malformed', async () =>
{
    const f = new CatalogueFetch(Catalogues.Good, () => new Response('{}', { status: 202 }))
    const client = new AgenticClient({ platform: FakeConsole.Base }, FakeConsole.Bearer, f.Fetch)
    await assert.rejects(() => client.Invoke('platform', 'a.b.c'), /queued answer without an approval/)
})

test('a failed catalogue load is not cached (next call retries) and malformed entries are skipped', async () =>
{
    let first = true
    const f = new CatalogueFetch(() =>
    {
        if (first)
        {
            first = false
            return new Response('', { status: 503 })
        }
        return Catalogues.Good()
    }, () => new Response('{}', { status: 200 }))
    const client = new AgenticClient({ platform: FakeConsole.Base }, FakeConsole.Bearer, f.Fetch)
    await assert.rejects(() => client.Invoke('platform', 'a.b.c'), /catalogue failed: status 503/)
    assert.equal((await client.Invoke('platform', 'a.b.c')).status, 'executed')
    await assert.rejects(() => client.Invoke('platform', 'bad.entry.x'), /unknown action/)
    assert.equal(f.catalogueCalls, 2)
})
