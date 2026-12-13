import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { describe, it } from 'node:test'
import type { OperatorApiClient } from '../../../runtime/server/operator-api-client.js'
import type { ServerRuntime } from '../../../runtime/server/server-runtime.js'
import type { ILoopApi } from '../../../runtime/server/loop-api.js'
import { EnvStatus, EnvType, Template } from '../../../runtime/wire/wire-types.js'
import { ConsoleTarget, ConsoleTargetEnv } from '../console-target.js'

/**
 * Black-box environment lifecycle: the tenant owner creates / starts / stops / deletes an environment through the tenant
 * API (platform-admin tenant-plane/tenant-api/tenant-api-endpoint.ts), and the operator reads the result back through the
 * platform admin list (control-plane-host.ts `GET /api/environments`, the reconciled list).
 */
class EnvSuite
{
    public static readonly Target = new ConsoleTarget()
    public static readonly Env = ConsoleTargetEnv
    public static readonly Vars: readonly string[] = [
        ConsoleTargetEnv.PlatformUrl, ConsoleTargetEnv.OperatorEmail, ConsoleTargetEnv.OperatorPasswordFile, ConsoleTargetEnv.TenantId,
        ConsoleTargetEnv.TenantUrl, ConsoleTargetEnv.OwnerEmail, ConsoleTargetEnv.OwnerPasswordFile,
    ]
    public static readonly ListPath = '/api/environments'
    public static readonly TenantEnvsPath = '/tenant-api/environments'
    public static readonly ActionStop = 'stop'
    public static readonly ActionStart = 'start'
    public static readonly ActionRestart = 'restart'
    public static readonly MethodGet = 'GET'
    public static readonly MethodPost = 'POST'
    public static readonly MethodDelete = 'DELETE'
    public static readonly StatusOk = 200
    public static readonly StatusCreated = 201
    public static readonly StatusNoContent = 204
    public static readonly StatusBadRequest = 400
    public static readonly StatusNotFound = 404
    public static readonly StatusConflict = 409
    public static readonly NamePrefix = 'e2e-env-'
    public static readonly NameBytes = 4
    public static readonly HexEncoding = 'hex'
    public static readonly SecretKey = /secret|password|token|adminpw|credential/i
    public static readonly DtoKeys: readonly string[] = [
        'name', 'template', 'type', 'environmentId', 'hiveId', 'tenantId', 'hostPort', 'status', 'createdAt', 'httpUrl', 'wsUrl', 'uiBundle', 'idpBaseDomain',
    ]
    public static readonly NameKey = 'name'
    public static readonly StatusKey = 'status'
    public static readonly TypeKey = 'type'
    public static readonly TenantIdKey = 'tenantId'
    public static readonly EnvironmentIdKey = 'environmentId'

    public static readonly SkipOidcClient = 'needs the IdP token + authorize target: the created environment\'s OIDC client is exercised at the tenant IdP (client_credentials with its secret OK, secret+"x" refused; authorize redirect_uri exact URI accepted, bare URI refused; ledger environment-service.test.ts:1285-1289,1472-1473), but the suite has no E2E_CONSOLES_* variable naming the tenant IdP realm base URL or the client id/secret source (the env DTO exposes neither). Add the IdP base URL variable and the federated hive environment, then assert the token endpoint behaviour; the allow-list CONTENTS stay (c).'
    public static readonly SkipIdpDeregister = 'needs the IdP admin client lookup: after Delete of a federated (hive-bound) environment its OIDC client is absent at the tenant IdP, present after create (ledger environment-service.test.ts:825,829). The suite has no variable naming the IdP admin endpoint / admin token file for the tenant realm; the console env-delete result (204) is asserted in the lifecycle test above.'
    public static readonly SkipPersistedSecret = 'needs a test-only inspection endpoint (gap-ledger class c, environment-service.test.ts:1353): no API returns the raw persisted registry record, so "the record on disk never contains the OIDC secret" cannot be read black-box. The secret-hygiene half on API responses (the environment DTO and the list carry no secret/password/token key) is asserted in the create test above.'
    public static readonly SkipStateInjection = 'state injection is unreachable black-box (gap-ledger needs-judgment, per case in retired-to-console-repo.md): ReconcileStatus on a seeded Running-not-ready / Stopped / Failed / Unknown record, legacy records without a type, in-cluster records without composed endpoints, and Registry.Put seeded Runtime records have no create-then-transition path through the public APIs (the real reconcile of a live environment is observed by the list above).'
    public static readonly SkipInProcess = 'EnvironmentService in-process semantics (ordered docker/bundle/seed/IdP call sequence, rollback on Up failure, fake Docker/port/bundle/seeder/IdP/admin-proxy as the subject, token-grant composition via a recording proxy, tunnel/lease pools, change-subscriber isolation, hive placement validation) are not black-box e2e: retired to pragmatic-platform-admin (see retired-to-console-repo.md, environment-service.test.ts rows).'

    public static NewName(): string
    {
        return EnvSuite.NamePrefix + randomBytes(EnvSuite.NameBytes).toString(EnvSuite.HexEncoding)
    }

    public static EnvPath(name: string): string
    {
        return EnvSuite.TenantEnvsPath + '/' + encodeURIComponent(name)
    }

    public static ActionPath(name: string, action: string): string
    {
        return EnvSuite.EnvPath(name) + '/' + action
    }

    public static CreateBody(name: string): Record<string, unknown>
    {
        return { name, template: Template.DevBlank, type: EnvType.Development }
    }
}

/** One owner session over the tenant API plus an operator list reader; closed with the fixture. */
class EnvFixture
{
    private constructor(
        public readonly Runtime: ServerRuntime,
        public readonly Owner: ILoopApi,
        public readonly Operator: OperatorApiClient,
        private readonly created: string[])
    {
    }

    public static async Open(): Promise<EnvFixture>
    {
        const owner = EnvSuite.Target.TenantRuntime(EnvSuite.Target.Value(EnvSuite.Env.TenantUrl), EnvSuite.Env.OwnerEmail, EnvSuite.Env.OwnerPasswordFile)
        const operator = await EnvSuite.Target.OperatorJson()
        return new EnvFixture(owner.Runtime, owner.Api, operator, [])
    }

    /** Creates a development environment and remembers it for cleanup. */
    public async Create(name: string): Promise<{ status: number; body: Record<string, unknown> | undefined }>
    {
        this.created.push(name)
        const answer = await this.Owner.Call(EnvSuite.MethodPost, EnvSuite.TenantEnvsPath, EnvSuite.CreateBody(name))
        return { status: answer.status, body: answer.body }
    }

    /** The platform admin's reconciled list of this tenant's environment records named `name`. */
    public async Listed(name: string): Promise<Record<string, unknown>[]>
    {
        const answer = await this.Operator.CallJson(EnvSuite.MethodGet, EnvSuite.ListPath)
        assert.equal(answer.status, EnvSuite.StatusOk, 'platform admin environment list answers')
        assert.ok(Array.isArray(answer.json), 'the environment list is an array')
        return (answer.json as Record<string, unknown>[]).filter(e => e[EnvSuite.NameKey] === name)
    }

    public async Action(name: string, action: string): Promise<{ status: number; body: Record<string, unknown> | undefined }>
    {
        const answer = await this.Owner.Call(EnvSuite.MethodPost, EnvSuite.ActionPath(name, action))
        return { status: answer.status, body: answer.body }
    }

    /** Best-effort removal of everything this fixture created, then closes the owner session. */
    public async Close(): Promise<void>
    {
        for (const name of this.created)
        {
            await this.Owner.Call(EnvSuite.MethodDelete, EnvSuite.EnvPath(name)).catch(() => undefined)
        }
        await this.Runtime.Close()
    }
}

describe('environment service (black-box)', () =>
{
    it('Create answers a Running development environment and the platform list shows exactly that record without secrets', { skip: EnvSuite.Target.SkipUnless(EnvSuite.Vars) }, async () =>
    {
        const fixture = await EnvFixture.Open()
        try
        {
            const name = EnvSuite.NewName()
            const created = await fixture.Create(name)
            assert.equal(created.status, EnvSuite.StatusCreated)
            assert.equal(created.body?.[EnvSuite.NameKey], name)
            assert.equal(created.body?.[EnvSuite.StatusKey], EnvStatus.Running)
            assert.equal(created.body?.[EnvSuite.TypeKey], EnvType.Development, 'the chosen type is stored on the record')
            assert.equal(typeof created.body?.[EnvSuite.EnvironmentIdKey], 'string')
            const listed = await fixture.Listed(name)
            assert.equal(listed.length, 1, 'exactly one record is listed for the created environment')
            assert.equal(listed[0]?.[EnvSuite.StatusKey], EnvStatus.Running)
            assert.equal(listed[0]?.[EnvSuite.TypeKey], EnvType.Development)
            assert.equal(listed[0]?.[EnvSuite.TenantIdKey], EnvSuite.Target.Value(EnvSuite.Env.TenantId), 'the environment is bound to the owner\'s tenant')
            for (const dto of [created.body ?? {}, listed[0] ?? {}])
            {
                for (const key of Object.keys(dto))
                {
                    assert.ok(EnvSuite.DtoKeys.includes(key), 'unexpected environment DTO key: ' + key)
                    assert.ok(!EnvSuite.SecretKey.test(key), 'a secret-shaped key leaked on the wire: ' + key)
                }
            }
        }
        finally
        {
            await fixture.Close()
        }
    })

    it('Stop marks it Stopped, Start and Restart bring it back Running, as the platform list reports', { skip: EnvSuite.Target.SkipUnless(EnvSuite.Vars) }, async () =>
    {
        const fixture = await EnvFixture.Open()
        try
        {
            const name = EnvSuite.NewName()
            assert.equal((await fixture.Create(name)).status, EnvSuite.StatusCreated)
            const stopped = await fixture.Action(name, EnvSuite.ActionStop)
            assert.equal(stopped.status, EnvSuite.StatusOk)
            assert.equal(stopped.body?.[EnvSuite.StatusKey], EnvStatus.Stopped)
            assert.equal((await fixture.Listed(name))[0]?.[EnvSuite.StatusKey], EnvStatus.Stopped)
            const started = await fixture.Action(name, EnvSuite.ActionStart)
            assert.equal(started.status, EnvSuite.StatusOk)
            assert.equal(started.body?.[EnvSuite.StatusKey], EnvStatus.Running)
            assert.equal((await fixture.Listed(name))[0]?.[EnvSuite.StatusKey], EnvStatus.Running)
            const restarted = await fixture.Action(name, EnvSuite.ActionRestart)
            assert.equal(restarted.status, EnvSuite.StatusOk)
            assert.equal(restarted.body?.[EnvSuite.StatusKey], EnvStatus.Running)
            assert.equal((await fixture.Listed(name))[0]?.[EnvSuite.StatusKey], EnvStatus.Running)
        }
        finally
        {
            await fixture.Close()
        }
    })

    it('Start, Stop and Delete of an unknown environment are refused 404 and create nothing', { skip: EnvSuite.Target.SkipUnless(EnvSuite.Vars) }, async () =>
    {
        const fixture = await EnvFixture.Open()
        try
        {
            const name = EnvSuite.NewName()
            assert.equal((await fixture.Action(name, EnvSuite.ActionStart)).status, EnvSuite.StatusNotFound)
            assert.equal((await fixture.Action(name, EnvSuite.ActionStop)).status, EnvSuite.StatusNotFound)
            assert.equal((await fixture.Owner.Call(EnvSuite.MethodDelete, EnvSuite.EnvPath(name))).status, EnvSuite.StatusNotFound)
            assert.equal((await fixture.Listed(name)).length, 0)
        }
        finally
        {
            await fixture.Close()
        }
    })

    it('Delete answers 204 and the environment disappears from the platform list', { skip: EnvSuite.Target.SkipUnless(EnvSuite.Vars) }, async () =>
    {
        const fixture = await EnvFixture.Open()
        try
        {
            const name = EnvSuite.NewName()
            assert.equal((await fixture.Create(name)).status, EnvSuite.StatusCreated)
            assert.equal((await fixture.Listed(name)).length, 1)
            assert.equal((await fixture.Owner.Call(EnvSuite.MethodDelete, EnvSuite.EnvPath(name))).status, EnvSuite.StatusNoContent)
            assert.equal((await fixture.Listed(name)).length, 0, 'the deleted environment is unregistered')
        }
        finally
        {
            await fixture.Close()
        }
    })

    it('Create with a duplicate name is refused 409 and leaves one environment', { skip: EnvSuite.Target.SkipUnless(EnvSuite.Vars) }, async () =>
    {
        const fixture = await EnvFixture.Open()
        try
        {
            const name = EnvSuite.NewName()
            assert.equal((await fixture.Create(name)).status, EnvSuite.StatusCreated)
            assert.equal((await fixture.Create(name)).status, EnvSuite.StatusConflict)
            assert.equal((await fixture.Listed(name)).length, 1)
        }
        finally
        {
            await fixture.Close()
        }
    })

    it('two overlapping Creates for the same name yield one environment and one conflict, and the name stays usable', { skip: EnvSuite.Target.SkipUnless(EnvSuite.Vars) }, async () =>
    {
        const fixture = await EnvFixture.Open()
        try
        {
            const name = EnvSuite.NewName()
            const [a, b] = await Promise.all([fixture.Create(name), fixture.Create(name)])
            const statuses = [a.status, b.status].sort()
            assert.deepEqual(statuses, [EnvSuite.StatusCreated, EnvSuite.StatusConflict])
            assert.equal((await fixture.Listed(name)).length, 1)
        }
        finally
        {
            await fixture.Close()
        }
    })

    it('Create with an invalid body is refused 400 and registers nothing', { skip: EnvSuite.Target.SkipUnless(EnvSuite.Vars) }, async () =>
    {
        const fixture = await EnvFixture.Open()
        try
        {
            const name = EnvSuite.NewName()
            const answer = await fixture.Owner.Call(EnvSuite.MethodPost, EnvSuite.TenantEnvsPath, { name, template: 'no-such-template', type: EnvType.Development })
            assert.equal(answer.status, EnvSuite.StatusBadRequest)
            assert.equal((await fixture.Listed(name)).length, 0)
        }
        finally
        {
            await fixture.Close()
        }
    })

    it.skip('a created hive-bound environment\'s OIDC client authenticates with its secret, rejects secret+x, and enforces the redirect allow-list [needs IdP token/authorize target]', () =>
    {
        assert.fail(EnvSuite.SkipOidcClient)
    })

    it.skip('Delete of a federated environment deregisters its OIDC client at the IdP [needs IdP admin client lookup]', () =>
    {
        assert.fail(EnvSuite.SkipIdpDeregister)
    })

    it.skip('the persisted registry record never contains the OIDC secret [needs inspection endpoint (c)]', () =>
    {
        assert.fail(EnvSuite.SkipPersistedSecret)
    })

    it.skip('ReconcileStatus idempotence on seeded records and Registry.Put-seeded preconditions [state injection, not black-box reachable]', () =>
    {
        assert.fail(EnvSuite.SkipStateInjection)
    })

    it.skip('EnvironmentService in-process semantics (call ordering, rollback, fakes, token grants, tunnels, placement) [belong in the platform-admin unit suite]', () =>
    {
        assert.fail(EnvSuite.SkipInProcess)
    })
})
