import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ApiAnswer } from '../../wire/wire-types.js'
import type { ILoopApi } from '../loop-api.js'
import { SyncedGroupClient } from '../synced-group-client.js'

interface Call
{
    method: string
    path: string
    body: unknown
}

class FakeOwnerApi implements ILoopApi
{
    public readonly Calls: Call[] = []

    public constructor(private readonly answer: ApiAnswer)
    {
    }

    public async Call(method: string, path: string, body?: unknown): Promise<ApiAnswer>
    {
        this.Calls.push({ method, path, body })
        return this.answer
    }
}

test('Inject PUTs the group and its full member set to the owner tenant-api leaf', async () =>
{
    const api = new FakeOwnerApi({ status: 200, body: { ok: true } })
    await new SyncedGroupClient(api).Inject('acme dev', 'idp-eng', ['dana', 'erin'])
    assert.deepEqual(api.Calls, [{ method: 'PUT', path: '/tenant-api/environments/acme%20dev/admin/synced-groups', body: { group: 'idp-eng', members: ['dana', 'erin'] } }])
})

test('Inject failure names the status and server error', async () =>
{
    const api = new FakeOwnerApi({ status: 403, body: { error: 'forbidden' } })
    await assert.rejects(new SyncedGroupClient(api).Inject('e1', 'idp-eng', ['dana']), (error: Error) => error.message === 'synced group inject failed: status 403: forbidden')
})
