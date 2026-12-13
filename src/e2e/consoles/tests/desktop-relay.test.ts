import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { WebSocket } from 'ws'
import { ConsoleTarget, ConsoleTargetEnv } from '../console-target.js'

/** The outcome of one relay upgrade attempt: the plain HTTP status of a refusal, or the open socket of an admitted upgrade. */
interface RelayDial
{
    status: number
    socket?: WebSocket
}

/** Opens the desktop relay's WebSocket upgrade against the tenant console and reports how it answered. */
class RelayProbe
{
    private static readonly Authorization = 'Authorization'
    private static readonly BearerPrefix = 'Bearer '
    private static readonly OpenEvent = 'open'
    private static readonly RefusedEvent = 'unexpected-response'
    private static readonly ErrorEvent = 'error'
    private static readonly CloseEvent = 'close'
    private static readonly HttpPrefix = /^http/
    private static readonly WsScheme = 'ws'
    private static readonly SwitchingProtocols = 101
    private static readonly RelayPath = '/desktop/relay'
    private static readonly EnvironmentParam = 'environment'
    private static readonly ActionParam = 'action'
    private static readonly OriginHeader = 'Origin'
    private static readonly CloseTimeoutMessage = 'the relay did not drop the connection in time'
    private static readonly CloseTimeoutMs = 15_000

    public static readonly ActionInspect = 'inspect'
    public static readonly ActionUnknown = 'no-such-action'

    public constructor(private readonly baseUrl: string)
    {
    }

    public Dial(environment: string | undefined, action: string, bearer?: string, origin?: string): Promise<RelayDial>
    {
        const C = RelayProbe
        const query = new URLSearchParams()
        if (environment !== undefined)
        {
            query.set(C.EnvironmentParam, environment)
        }
        query.set(C.ActionParam, action)
        const url = this.baseUrl.replace(C.HttpPrefix, C.WsScheme) + C.RelayPath + '?' + query.toString()
        const headers: Record<string, string> = {}
        if (bearer !== undefined)
        {
            headers[C.Authorization] = C.BearerPrefix + bearer
        }
        if (origin !== undefined)
        {
            headers[C.OriginHeader] = origin
        }
        return new Promise<RelayDial>(resolve =>
        {
            const socket = new WebSocket(url, { headers })
            socket.once(C.OpenEvent, () => resolve({ status: C.SwitchingProtocols, socket }))
            socket.once(C.RefusedEvent, (_req, res) =>
            {
                res.resume()
                resolve({ status: res.statusCode ?? 0 })
            })
            socket.once(C.ErrorEvent, () => resolve({ status: 0 }))
        })
    }

    /** Resolves with the close code once the socket is dropped; rejects when it stays open past the timeout. */
    public static Dropped(socket: WebSocket): Promise<number>
    {
        const C = RelayProbe
        return new Promise<number>((resolve, reject) =>
        {
            const timer = setTimeout(() => reject(new Error(C.CloseTimeoutMessage)), C.CloseTimeoutMs)
            socket.once(C.CloseEvent, code =>
            {
                clearTimeout(timer)
                resolve(code)
            })
        })
    }
}

/** Black-box desktop-relay assertions against the tenant console's real `/desktop/relay` endpoint (route from tenant-plane DesktopRelay.Path). */
class Relay
{
    public static readonly Target = new ConsoleTarget()
    public static readonly Env = ConsoleTargetEnv
    public static readonly OwnerPasswordPath = (tenantId: string): string => `/api/tenants/${encodeURIComponent(tenantId)}/owner-password`
    public static readonly TenantPath = (tenantId: string): string => `/api/tenants/${encodeURIComponent(tenantId)}`
    public static readonly MethodPost = 'POST'
    public static readonly MethodDelete = 'DELETE'
    public static readonly StatusOk = 200
    public static readonly StatusUpgraded = 101
    public static readonly StatusBadRequest = 400
    public static readonly StatusUnauthorized = 401
    public static readonly StatusForbidden = 403
    public static readonly ForeignOrigin = 'https://evil.example'
    public static readonly UnknownEnvironment = 'no-such-environment-for-e2e'
    public static readonly NotATokenBearer = 'not-a-token'
    public static readonly RefusalVars: readonly string[] = [ConsoleTargetEnv.TenantUrl, ConsoleTargetEnv.DesktopTokenFile, ConsoleTargetEnv.DesktopRelayEnvironment]
    public static readonly ResetVars: readonly string[] = [
        ConsoleTargetEnv.PlatformUrl, ConsoleTargetEnv.OperatorEmail, ConsoleTargetEnv.OperatorPasswordFile, ConsoleTargetEnv.TenantId,
        ConsoleTargetEnv.TenantUrl, ConsoleTargetEnv.DesktopTokenFile, ConsoleTargetEnv.DesktopRelayEnvironment,
    ]
    public static readonly DeleteVars: readonly string[] = [
        ConsoleTargetEnv.PlatformUrl, ConsoleTargetEnv.OperatorEmail, ConsoleTargetEnv.OperatorPasswordFile, ConsoleTargetEnv.DisposableTenantId,
        ConsoleTargetEnv.DisposableTenantUrl, ConsoleTargetEnv.DisposableDesktopTokenFile, ConsoleTargetEnv.DesktopRelayEnvironment,
    ]
    public static readonly SkipIssuingRoute = 'the desktop token is minted by the real desktop sign-in (tenant-plane DesktopEndpoint /desktop/sign-in/begin + /complete, an OIDC code flow against the realm IdP with a loopback redirect), which has no plain API route to mint a token from a runtime; the token is therefore supplied as a FILE by the stack harness, and a client-runtime desktop sign-in (Task 10) can replace that.'
    public static readonly SkipUserVisible = 'HANDED TO TASK 10 client-runtime suite (b): a signed-in Plexus desktop observes its relay drop / is bounced to sign-in after a sign-out, a password change or a console retirement; the API-level refusal is asserted in this file.'
    public static readonly SkipInspection = 'needs a test-only inspection endpoint exposing the relay audit log / minted-credential revocations (console-owned `AuditRegistry` desktop audit and the env server credential list) to assert that a relay close revoked its minted credential and that refusals were audited (class c); the HTTP-level behaviour is asserted in this file.'
    public static readonly SkipRetired = 'DesktopRelay / RelayKit in-process units (fake upstream environment server, fake IRelayClock/IRelayTimer, in-memory TenantSessions store, fake directory/leases/mint service, DesktopRelayAllowlist / DesktopTargets / AuditThrottle classes) are not black-box e2e: retired to the console repo unit suites (see retired-to-console-repo.md, desktop-relay.test.ts rows).'

    public static Probe(urlVar: string): RelayProbe
    {
        return new RelayProbe(Relay.Target.Value(urlVar))
    }
}

describe('desktop relay (black-box)', () =>
{
    it('401 without a bearer or with a non-desktop bearer, 403 for any Origin header, 400 for an unknown action', { skip: Relay.Target.SkipUnless(Relay.RefusalVars) }, async () =>
    {
        const probe = Relay.Probe(Relay.Env.TenantUrl)
        const environment = Relay.Target.Value(Relay.Env.DesktopRelayEnvironment)
        const token = Relay.Target.Secret(Relay.Env.DesktopTokenFile)
        assert.equal((await probe.Dial(environment, RelayProbe.ActionInspect)).status, Relay.StatusUnauthorized, 'no bearer')
        assert.equal((await probe.Dial(environment, RelayProbe.ActionInspect, Relay.NotATokenBearer)).status, Relay.StatusUnauthorized, 'a bearer that is no token')
        assert.equal((await probe.Dial(environment, RelayProbe.ActionInspect, token, Relay.ForeignOrigin)).status, Relay.StatusForbidden, 'Origin is refused even with a valid desktop bearer')
        assert.equal((await probe.Dial(environment, RelayProbe.ActionUnknown, token)).status, Relay.StatusBadRequest, 'unknown action')
        assert.equal((await probe.Dial(undefined, RelayProbe.ActionInspect, token)).status, Relay.StatusBadRequest, 'missing environment')
    })

    it('403 for an environment the desktop principal may not target', { skip: Relay.Target.SkipUnless(Relay.RefusalVars) }, async () =>
    {
        const probe = Relay.Probe(Relay.Env.TenantUrl)
        const token = Relay.Target.Secret(Relay.Env.DesktopTokenFile)
        assert.equal((await probe.Dial(Relay.UnknownEnvironment, RelayProbe.ActionInspect, token)).status, Relay.StatusForbidden)
    })

    it('an owner reset ends the owner\'s desktop session: the open relay is dropped and the desktop bearer is then refused 401', { skip: Relay.Target.SkipUnless(Relay.ResetVars) }, async () =>
    {
        const probe = Relay.Probe(Relay.Env.TenantUrl)
        const environment = Relay.Target.Value(Relay.Env.DesktopRelayEnvironment)
        const token = Relay.Target.Secret(Relay.Env.DesktopTokenFile)
        const before = await probe.Dial(environment, RelayProbe.ActionInspect, token)
        assert.equal(before.status, Relay.StatusUpgraded, 'the relay is accepted before the revocation')
        const dropped = RelayProbe.Dropped(before.socket as WebSocket)
        const operator = await Relay.Target.Operator()
        const reset = await operator.Call(Relay.MethodPost, Relay.OwnerPasswordPath(Relay.Target.Value(Relay.Env.TenantId)))
        assert.equal(reset.status, Relay.StatusOk)
        await dropped
        assert.equal((await probe.Dial(environment, RelayProbe.ActionInspect, token)).status, Relay.StatusUnauthorized, 'the revoked desktop bearer is refused after the revocation')
    })

    it('deleting the tenant closes its open relay and its desktop bearer is then refused 401', { skip: Relay.Target.SkipUnless(Relay.DeleteVars) }, async () =>
    {
        const probe = Relay.Probe(Relay.Env.DisposableTenantUrl)
        const environment = Relay.Target.Value(Relay.Env.DesktopRelayEnvironment)
        const token = Relay.Target.Secret(Relay.Env.DisposableDesktopTokenFile)
        const before = await probe.Dial(environment, RelayProbe.ActionInspect, token)
        assert.equal(before.status, Relay.StatusUpgraded, 'the relay is accepted before the tenant is deleted')
        const dropped = RelayProbe.Dropped(before.socket as WebSocket)
        const operator = await Relay.Target.Operator()
        const deleted = await operator.Call(Relay.MethodDelete, Relay.TenantPath(Relay.Target.Value(Relay.Env.DisposableTenantId)))
        assert.equal(deleted.status, Relay.StatusOk)
        await dropped
        assert.notEqual((await probe.Dial(environment, RelayProbe.ActionInspect, token)).status, Relay.StatusUpgraded, 'the deleted tenant\'s desktop bearer is refused')
    })

    it.skip('desktop token issued by a real sign-in rather than a harness-supplied file [needs desktop-session issue route]', () =>
    {
        assert.fail(Relay.SkipIssuingRoute)
    })

    it.skip('sign-out / password change / console retirement drop the desktop\'s relay [handed to Task 10 client-runtime suite]', () =>
    {
        assert.fail(Relay.SkipUserVisible)
    })

    it.skip('a relay close revokes its minted credential; refusals and contribute/publish outcomes are audited [needs relay-audit / credential-list inspection endpoint]', () =>
    {
        assert.fail(Relay.SkipInspection)
    })

    it.skip('DesktopRelay in-process semantics (frame allowlists, pending caps, heartbeat/deadline clock, lease accounting, dial-race handling, retirement code) [belong in the console repo unit suites]', () =>
    {
        assert.fail(Relay.SkipRetired)
    })
})
