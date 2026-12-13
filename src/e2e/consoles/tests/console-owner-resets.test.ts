import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ConsoleTarget, ConsoleTargetEnv } from '../console-target.js'

/** Black-box owner-reset assertions: the platform API resets, the tenant console API answers 401/200 per token. */
class Reset
{
    public static readonly Target = new ConsoleTarget()
    public static readonly Env = ConsoleTargetEnv
    public static readonly ProbePath = '/tenant-api/environments'
    public static readonly MethodGet = 'GET'
    public static readonly MethodPost = 'POST'
    public static readonly OwnerPasswordPath = (tenantId: string): string => `/api/tenants/${encodeURIComponent(tenantId)}/owner-password`
    public static readonly StatusOk = 200
    public static readonly StatusUnauthorized = 401
    public static readonly PrimaryVars: readonly string[] = [
        ConsoleTargetEnv.PlatformUrl, ConsoleTargetEnv.OperatorEmail, ConsoleTargetEnv.OperatorPasswordFile, ConsoleTargetEnv.TenantId,
        ConsoleTargetEnv.TenantUrl, ConsoleTargetEnv.OwnerEmail, ConsoleTargetEnv.OwnerPasswordFile,
        ConsoleTargetEnv.OtherEmail, ConsoleTargetEnv.OtherPasswordFile,
    ]
    public static readonly IsolationVars: readonly string[] = [...Reset.PrimaryVars, ConsoleTargetEnv.OtherTenantUrl]
    public static readonly SkipOwnerResetStore = 'ConsoleOwnerResets store (marker-file Load/Record/Of/Forget) and ConsoleOwnerResetFollower (marker, retry, restart) are in-process class units, not black-box e2e: they belong in the console repo\'s own unit suite (owner decision to retire from e2e; ledger row console-owner-resets.test.ts:81-135).'
    public static readonly SkipSocketsClosed = 'HANDED TO TASK 10 client-runtime suite (b): after an owner reset the owner console/desktop sockets and relays are closed; observed as a live WS drop by a connected client (ledger console-owner-resets.test.ts:251-267).'
}

describe('owner reset (black-box)', () =>
{
    it('a reset ends the owner session (401) while another principal in the tenant stays valid (200)', { skip: Reset.Target.SkipUnless(Reset.PrimaryVars) }, async () =>
    {
        const owner = Reset.Target.TenantRuntime(Reset.Target.Value(Reset.Env.TenantUrl), Reset.Env.OwnerEmail, Reset.Env.OwnerPasswordFile)
        const other = Reset.Target.TenantRuntime(Reset.Target.Value(Reset.Env.TenantUrl), Reset.Env.OtherEmail, Reset.Env.OtherPasswordFile)
        try
        {
            assert.equal((await owner.Api.Call(Reset.MethodGet, Reset.ProbePath)).status, Reset.StatusOk, 'owner is signed in before the reset')
            assert.equal((await other.Api.Call(Reset.MethodGet, Reset.ProbePath)).status, Reset.StatusOk, 'other principal is signed in before the reset')
            const operator = await Reset.Target.Operator()
            const reset = await operator.Call(Reset.MethodPost, Reset.OwnerPasswordPath(Reset.Target.Value(Reset.Env.TenantId)))
            assert.equal(reset.status, Reset.StatusOk)
            assert.equal((await owner.Api.Call(Reset.MethodGet, Reset.ProbePath)).status, Reset.StatusUnauthorized, 'the revoked owner token is refused')
            assert.equal((await other.Api.Call(Reset.MethodGet, Reset.ProbePath)).status, Reset.StatusOk, 'the other principal is unaffected')
        }
        finally
        {
            await owner.Runtime.Close()
            await other.Runtime.Close()
        }
    })

    it('a reset ends the owner session only in the reset tenant: the same principal in another tenant stays valid', { skip: Reset.Target.SkipUnless(Reset.IsolationVars) }, async () =>
    {
        const reset = Reset.Target.TenantRuntime(Reset.Target.Value(Reset.Env.TenantUrl), Reset.Env.OwnerEmail, Reset.Env.OwnerPasswordFile)
        const elsewhere = Reset.Target.TenantRuntime(Reset.Target.Value(Reset.Env.OtherTenantUrl), Reset.Env.OwnerEmail, Reset.Env.OwnerPasswordFile)
        try
        {
            assert.equal((await reset.Api.Call(Reset.MethodGet, Reset.ProbePath)).status, Reset.StatusOk)
            assert.equal((await elsewhere.Api.Call(Reset.MethodGet, Reset.ProbePath)).status, Reset.StatusOk)
            const operator = await Reset.Target.Operator()
            assert.equal((await operator.Call(Reset.MethodPost, Reset.OwnerPasswordPath(Reset.Target.Value(Reset.Env.TenantId)))).status, Reset.StatusOk)
            assert.equal((await reset.Api.Call(Reset.MethodGet, Reset.ProbePath)).status, Reset.StatusUnauthorized)
            assert.equal((await elsewhere.Api.Call(Reset.MethodGet, Reset.ProbePath)).status, Reset.StatusOk, 'the other tenant\'s session survives')
        }
        finally
        {
            await reset.Runtime.Close()
            await elsewhere.Runtime.Close()
        }
    })

    it.skip('owner reset closes the owner console/desktop sockets and relays (live WS drop) [handed to Task 10 client-runtime suite]', () =>
    {
        assert.fail(Reset.SkipSocketsClosed)
    })

    it.skip('ConsoleOwnerResets store and ConsoleOwnerResetFollower semantics [belongs in the console repo unit suite]', () =>
    {
        assert.fail(Reset.SkipOwnerResetStore)
    })
})
