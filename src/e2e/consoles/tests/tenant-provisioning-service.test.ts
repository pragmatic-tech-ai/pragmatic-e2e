import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ConsoleTarget, ConsoleTargetEnv } from '../console-target.js'

/** Black-box provisioning assertions: the platform API resets / deletes, the tenant console API answers per token. */
class Prov
{
    public static readonly Target = new ConsoleTarget()
    public static readonly Env = ConsoleTargetEnv
    public static readonly ProbePath = '/tenant-api/environments'
    public static readonly MethodGet = 'GET'
    public static readonly MethodPost = 'POST'
    public static readonly MethodDelete = 'DELETE'
    public static readonly OwnerPasswordPath = (tenantId: string): string => `/api/tenants/${encodeURIComponent(tenantId)}/owner-password`
    public static readonly TenantPath = (tenantId: string): string => `/api/tenants/${encodeURIComponent(tenantId)}`
    public static readonly OwnerEmailKey = 'ownerEmail'
    public static readonly OwnerPasswordKey = 'ownerPassword'
    public static readonly StatusOk = 200
    public static readonly StatusUnauthorized = 401
    public static readonly ResetVars: readonly string[] = [
        ConsoleTargetEnv.PlatformUrl, ConsoleTargetEnv.OperatorEmail, ConsoleTargetEnv.OperatorPasswordFile, ConsoleTargetEnv.TenantId,
        ConsoleTargetEnv.TenantUrl, ConsoleTargetEnv.OwnerEmail, ConsoleTargetEnv.OwnerPasswordFile,
        ConsoleTargetEnv.OtherEmail, ConsoleTargetEnv.OtherPasswordFile,
    ]
    public static readonly ForgetVars: readonly string[] = [
        ConsoleTargetEnv.PlatformUrl, ConsoleTargetEnv.OperatorEmail, ConsoleTargetEnv.OperatorPasswordFile,
        ConsoleTargetEnv.DisposableTenantId, ConsoleTargetEnv.DisposableTenantUrl, ConsoleTargetEnv.OwnerEmail, ConsoleTargetEnv.OwnerPasswordFile,
    ]
    public static readonly SkipDesktopSession = 'needs the desktop-session issue route: the desktop token is issued by the tenant console\'s desktop sign-in (tenant-admin-server desktop relay), which has no plain API route in the console source to mint a token from a runtime; assert the revoked desktop token here once that route (or a client-runtime desktop sign-in) is available. Browser-session revocation is asserted above (ledger tenant-provisioning-service.test.ts:365-376).'
    public static readonly SkipSocketsClosed = 'HANDED TO TASK 10 client-runtime suite (b): after tenant deletion a connected client observes its socket close / is bounced to sign-in (ledger tenant-provisioning-service.test.ts:172-179); the API-level refusal is asserted above.'
    public static readonly SkipInProcess = 'TenantProvisioningService / PlatformDirectory / IdpAdminClient in-process units (fake IdP, injected revokers, spy admin clients, realm-set access) are not black-box e2e: retired to the console repo unit suites (see retired-to-console-repo.md, tenant-provisioning-service.test.ts rows).'
}

describe('tenant provisioning (black-box)', () =>
{
    it('ResetOwnerPassword answers the new credentials once and revokes the owner session while another principal stays valid', { skip: Prov.Target.SkipUnless(Prov.ResetVars) }, async () =>
    {
        const owner = Prov.Target.TenantRuntime(Prov.Target.Value(Prov.Env.TenantUrl), Prov.Env.OwnerEmail, Prov.Env.OwnerPasswordFile)
        const other = Prov.Target.TenantRuntime(Prov.Target.Value(Prov.Env.TenantUrl), Prov.Env.OtherEmail, Prov.Env.OtherPasswordFile)
        try
        {
            assert.equal((await owner.Api.Call(Prov.MethodGet, Prov.ProbePath)).status, Prov.StatusOk, 'owner is signed in before the reset')
            assert.equal((await other.Api.Call(Prov.MethodGet, Prov.ProbePath)).status, Prov.StatusOk, 'other principal is signed in before the reset')
            const operator = await Prov.Target.Operator()
            const reset = await operator.Call(Prov.MethodPost, Prov.OwnerPasswordPath(Prov.Target.Value(Prov.Env.TenantId)))
            assert.equal(reset.status, Prov.StatusOk)
            assert.equal(reset.body?.[Prov.OwnerEmailKey], Prov.Target.Value(Prov.Env.OwnerEmail))
            assert.equal(typeof reset.body?.[Prov.OwnerPasswordKey], 'string')
            assert.equal((await owner.Api.Call(Prov.MethodGet, Prov.ProbePath)).status, Prov.StatusUnauthorized, 'the revoked owner token is refused')
            assert.equal((await other.Api.Call(Prov.MethodGet, Prov.ProbePath)).status, Prov.StatusOk, 'the other principal is unaffected')
        }
        finally
        {
            await owner.Runtime.Close()
            await other.Runtime.Close()
        }
    })

    it('deleting a tenant ends its sessions: the owner token is refused afterwards', { skip: Prov.Target.SkipUnless(Prov.ForgetVars) }, async () =>
    {
        const owner = Prov.Target.TenantRuntime(Prov.Target.Value(Prov.Env.DisposableTenantUrl), Prov.Env.OwnerEmail, Prov.Env.OwnerPasswordFile)
        try
        {
            assert.equal((await owner.Api.Call(Prov.MethodGet, Prov.ProbePath)).status, Prov.StatusOk, 'owner is signed in before the delete')
            const operator = await Prov.Target.Operator()
            const deleted = await operator.Call(Prov.MethodDelete, Prov.TenantPath(Prov.Target.Value(Prov.Env.DisposableTenantId)))
            assert.equal(deleted.status, Prov.StatusOk)
            assert.notEqual((await owner.Api.Call(Prov.MethodGet, Prov.ProbePath)).status, Prov.StatusOk, 'the deleted tenant\'s session is refused')
        }
        finally
        {
            await owner.Runtime.Close()
        }
    })

    it.skip('ResetOwnerPassword also revokes the owner desktop session (401) while others survive [needs desktop-session issue route]', () =>
    {
        assert.fail(Prov.SkipDesktopSession)
    })

    it.skip('ForgetTenant closes every live connection of the tenant [handed to Task 10 client-runtime suite]', () =>
    {
        assert.fail(Prov.SkipSocketsClosed)
    })

    it.skip('TenantProvisioningService in-process semantics (account index, realm seeding, failure/secret-leak, transport errors, reset lock, in-hive mode) [belong in the console repo unit suites]', () =>
    {
        assert.fail(Prov.SkipInProcess)
    })
})
