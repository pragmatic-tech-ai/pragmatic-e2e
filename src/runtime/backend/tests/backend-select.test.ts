import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BackendSelector } from '../backend-select.js'
import { KindStackBackend, type IKindStack, type KindStackDescriptor } from '../kind-stack-backend.js'
import { StandingHiveBackend, StandingHiveEnv } from '../standing-hive-backend.js'

const Issuer = 'https://idp-acme.hives.example.test/realms/acme'
const ConsoleUrl = 'https://acme.hives.example.test:28444'
const Edge = 'https://agent.example.test'

class FakeStack implements IKindStack
{
    public Calls: string[] = []
    public constructor(private readonly descriptor: KindStackDescriptor)
    {
    }

    public async Up(): Promise<void>
    {
        this.Calls.push('up')
    }

    public async ReadDescriptor(): Promise<KindStackDescriptor>
    {
        return this.descriptor
    }

    public async Down(): Promise<void>
    {
        this.Calls.push('down')
    }
}

describe('backend selection', () =>
{
    it('test_backend_select_returns_kind_by_default_and_standing_when_set', () =>
    {
        assert.ok(BackendSelector.SelectBackend({}) instanceof KindStackBackend)
        assert.ok(BackendSelector.SelectBackend({ E2E_BACKEND: 'kind' }) instanceof KindStackBackend)
        assert.ok(BackendSelector.SelectBackend({ E2E_BACKEND: 'standing' }) instanceof StandingHiveBackend)
        assert.throws(() => BackendSelector.SelectBackend({ E2E_BACKEND: 'bogus' }), /unknown E2E_BACKEND/)
    })
})

describe('KindStackBackend', () =>
{
    it('maps the stack descriptor to the handle and credentials, and tears the stack down', async () =>
    {
        const stack = new FakeStack({ platformAddress: Edge, tenantPlaneOrigin: ConsoleUrl, ownerEmail: 'o@x.test', ownerPasswordFile: '/p/pw', kubeContext: 'kind-pragmatic-hosted-plc7', idpCaFile: '/p/idp', realmIssuer: Issuer, desktopCaFile: '/p/ca' })
        const backend = new KindStackBackend(stack, 'journey')
        const out = await backend.Provision()
        assert.equal(out.handle.Name, 'journey')
        assert.equal(out.handle.ConsoleUrl, ConsoleUrl)
        assert.equal(out.handle.RealmIssuer, Issuer)
        assert.equal(out.creds.PasswordFile, '/p/pw')
        assert.equal(out.creds.CaFile, '/p/ca')
        await backend.Teardown()
        assert.deepEqual(stack.Calls, ['up', 'down'])
    })
})

describe('StandingHiveBackend', () =>
{
    it('builds handle and credentials from env, passing the secret as a file path only', async () =>
    {
        const dir = mkdtempSync(join(tmpdir(), 'standing-'))
        try
        {
            const pw = join(dir, 'pw')
            const ca = join(dir, 'ca')
            writeFileSync(pw, 'dummy')
            writeFileSync(ca, 'dummy')
            const E = StandingHiveEnv
            const backend = new StandingHiveBackend({ [E.ConsoleUrl]: ConsoleUrl, [E.RealmIssuer]: Issuer, [E.PlatformAddress]: Edge, [E.OwnerEmail]: 'o@x.test', [E.PasswordFile]: pw, [E.CaFile]: ca })
            const out = await backend.Provision()
            assert.equal(out.handle.Tenant, 'acme')
            assert.equal(out.creds.PasswordFile, pw)
            assert.equal(String(out.creds), '[client credentials]')
            await backend.Teardown()
        }
        finally
        {
            rmSync(dir, { recursive: true, force: true })
        }
    })

    it('rejects a missing env var and a missing secret file', async () =>
    {
        await assert.rejects(new StandingHiveBackend({}).Provision(), /missing required env var/)
        const E = StandingHiveEnv
        const env = { [E.ConsoleUrl]: ConsoleUrl, [E.RealmIssuer]: Issuer, [E.PlatformAddress]: Edge, [E.OwnerEmail]: 'o@x.test', [E.PasswordFile]: '/nope/pw', [E.CaFile]: '/nope/ca' }
        await assert.rejects(new StandingHiveBackend(env).Provision(), /not a readable file/)
    })
})
