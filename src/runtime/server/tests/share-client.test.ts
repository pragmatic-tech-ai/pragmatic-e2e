import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ShareStatus, ShareSubjectKind, type ListSharesParams, type ListSharesResultDto, type ShareParams, type ShareResultDto, type UnshareParams, type UnshareResultDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import { AppDataDeniedError } from '../app-data-client.js'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ShareClient, type IShareConnection } from '../share-client.js'

class FakeShareConnection implements IShareConnection
{
    public Closed = 0
    public readonly Shared: ShareParams[] = []
    public readonly Unshared: UnshareParams[] = []
    public readonly Listed: ListSharesParams[] = []
    public ShareAnswer: ShareResultDto = { status: ShareStatus.Applied }
    public Throw?: Error
    public UnshareAnswer: UnshareResultDto = { status: ShareStatus.Applied }
    public CloseThrows = false

    public async Share(params: ShareParams): Promise<ShareResultDto>
    {
        this.Shared.push(params)
        if (this.Throw) { throw this.Throw }
        return this.ShareAnswer
    }

    public async Unshare(params: UnshareParams): Promise<UnshareResultDto>
    {
        this.Unshared.push(params)
        return this.UnshareAnswer
    }

    public async ListShares(params: ListSharesParams): Promise<ListSharesResultDto>
    {
        this.Listed.push(params)
        return { grants: [{ concept: params.concept, recordId: params.id, subject: { kind: ShareSubjectKind.Principal, id: 'p1' }, rights: ['read'] }] }
    }

    public async Close(): Promise<void>
    {
        this.Closed++
        if (this.CloseThrows) { throw new Error('close boom') }
    }
}

class Fixture
{
    public static readonly Subject = { kind: ShareSubjectKind.Principal, id: 'p1' }
    public readonly Connection = new FakeShareConnection()
    public readonly Seen: Array<{ url: string, token: string }> = []
    public readonly Client = new ShareClient('ws://rt', () => 'tok', async (url, token) =>
    {
        this.Seen.push({ url, token })
        return this.Connection
    })
}

test('Share sends the DTO, uses the token and closes', async () =>
{
    const f = new Fixture()
    const result = await f.Client.Share('e1', 'Doc', 'r1', Fixture.Subject, ['read'])
    assert.equal(result.status, ShareStatus.Applied)
    assert.deepEqual(f.Connection.Shared, [{ concept: 'Doc', id: 'r1', subject: Fixture.Subject, rights: ['read'] }])
    assert.deepEqual(f.Seen, [{ url: 'ws://rt', token: 'tok' }])
    assert.equal(f.Connection.Closed, 1)
})

test('Unshare and ListShares send their DTOs and return typed results', async () =>
{
    const f = new Fixture()
    await f.Client.Unshare('e1', 'Doc', 'r1', Fixture.Subject)
    const listed = await f.Client.ListShares('e1', 'Doc', 'r1')
    assert.deepEqual(f.Connection.Unshared, [{ concept: 'Doc', id: 'r1', subject: Fixture.Subject }])
    assert.deepEqual(f.Connection.Listed, [{ concept: 'Doc', id: 'r1' }])
    assert.equal(listed.grants[0].subject.id, 'p1')
    assert.equal(f.Connection.Closed, 2)
})

test('a Denied status surfaces as AppDataDeniedError and closes', async () =>
{
    const f = new Fixture()
    f.Connection.ShareAnswer = { status: ShareStatus.Denied, reason: 'not owner' }
    await assert.rejects(f.Client.Share('e1', 'Doc', 'r1', Fixture.Subject, ['read']), AppDataDeniedError)
    assert.equal(f.Connection.Closed, 1)
})

test('a non-applied non-denied status is a plain error', async () =>
{
    const f = new Fixture()
    f.Connection.ShareAnswer = { status: ShareStatus.NotFound }
    await assert.rejects(f.Client.Share('e1', 'Doc', 'r1', Fixture.Subject, ['read']), (e: Error) => !(e instanceof AppDataDeniedError) && /not-found/.test(e.message))
})

test('closes on throw and a throwing close never masks the real error', async () =>
{
    const f = new Fixture()
    f.Connection.Throw = new Error('real failure')
    f.Connection.CloseThrows = true
    await assert.rejects(f.Client.Share('e1', 'Doc', 'r1', Fixture.Subject, ['read']), /real failure/)
    assert.equal(f.Connection.Closed, 1)
})

test('a thrown denial-looking error maps to AppDataDeniedError', async () =>
{
    const f = new Fixture()
    f.Connection.Throw = new Error('Forbidden: no permission')
    await assert.rejects(f.Client.Share('e1', 'Doc', 'r1', Fixture.Subject, ['read']), AppDataDeniedError)
    assert.equal(f.Connection.Closed, 1)
})

test('an invalid status stays a plain Error even when its reason mentions permission', async () =>
{
    const f = new Fixture()
    f.Connection.ShareAnswer = { status: ShareStatus.Invalid, reason: 'bad permission string' }
    await assert.rejects(f.Client.Share('e1', 'Doc', 'r1', Fixture.Subject, ['read']), (e: Error) => !(e instanceof AppDataDeniedError) && /invalid/.test(e.message))
    f.Connection.ShareAnswer = { status: ShareStatus.NotFound, reason: 'forbidden word' }
    await assert.rejects(f.Client.Share('e1', 'Doc', 'r1', Fixture.Subject, ['read']), (e: Error) => !(e instanceof AppDataDeniedError))
})

test('Unshare with a Denied status surfaces AppDataDeniedError', async () =>
{
    const f = new Fixture()
    f.Connection.UnshareAnswer = { status: ShareStatus.Denied }
    await assert.rejects(f.Client.Unshare('e1', 'Doc', 'r1', Fixture.Subject), AppDataDeniedError)
    assert.equal(f.Connection.Closed, 1)
})

test('FromTokenFile reads the token on every call', async () =>
{
    const file = join(mkdtempSync(join(tmpdir(), 'share-')), 'tok')
    const connection = new FakeShareConnection()
    const seen: string[] = []
    const client = ShareClient.FromTokenFile('ws://rt', file, async (_url, token) =>
    {
        seen.push(token)
        return connection
    })
    writeFileSync(file, 'one\n')
    await client.ListShares('e1', 'Doc', 'r1')
    writeFileSync(file, 'two\n')
    await client.ListShares('e1', 'Doc', 'r1')
    assert.deepEqual(seen, ['one', 'two'])
})
