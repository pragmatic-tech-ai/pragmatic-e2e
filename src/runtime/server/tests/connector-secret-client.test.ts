import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ApiAnswer } from '../../wire/wire-types.js'
import type { ILoopApi } from '../loop-api.js'
import { ConnectorSecretClient } from '../connector-secret-client.js'

interface Call
{
    method: string
    path: string
    body: unknown
}

class FakeOwnerApi implements ILoopApi
{
    public static readonly Secret = 'sk-live-do-not-leak-0123456789'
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

test('Set PUTs the secret to the owner tenant-api leaf', async () =>
{
    const api = new FakeOwnerApi({ status: 200, body: { ok: true } })
    await new ConnectorSecretClient(api).Set('acme dev', 'crm', FakeOwnerApi.Secret)
    assert.deepEqual(api.Calls, [{ method: 'PUT', path: '/tenant-api/environments/acme%20dev/admin/connector-credentials', body: { connectorId: 'crm', credentials: FakeOwnerApi.Secret } }])
})

test('Set failure names the status and server error and never the secret', async () =>
{
    const api = new FakeOwnerApi({ status: 403, body: { error: 'forbidden' } })
    await assert.rejects(new ConnectorSecretClient(api).Set('e1', 'crm', FakeOwnerApi.Secret), (error: Error) =>
        error.message === 'connector credentials set failed: status 403: forbidden' && !error.message.includes(FakeOwnerApi.Secret))
})

test('Status GETs the metadata and returns only the non-secret fields', async () =>
{
    const api = new FakeOwnerApi({ status: 200, body: { connectorId: 'crm', configured: true, leaked: FakeOwnerApi.Secret } })
    const status = await new ConnectorSecretClient(api).Status('e1', 'crm')
    assert.deepEqual(status, { connectorId: 'crm', configured: true })
    assert.deepEqual(api.Calls, [{ method: 'GET', path: '/tenant-api/environments/e1/admin/connector-credentials/crm', body: undefined }])
})

test('Status refuses an empty or malformed answer', async () =>
{
    await assert.rejects(new ConnectorSecretClient(new FakeOwnerApi({ status: 200 })).Status('e1', 'crm'), /answered without a body/)
    await assert.rejects(new ConnectorSecretClient(new FakeOwnerApi({ status: 200, body: { connectorId: 'crm' } })).Status('e1', 'crm'), /unexpected body/)
})
