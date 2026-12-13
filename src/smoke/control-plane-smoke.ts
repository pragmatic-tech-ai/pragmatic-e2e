/**
 * GATED PROBE smoke for a running control plane and one of its provisioned environments. NOT part of `tsx --test`.
 *
 * Probe-only (migrate-and-retire ruling): it no longer composes the control plane in-process (ControlPlaneHost,
 * EnvironmentService, the pg-mem OperatorSessions/OperatorIdentity, the registries) nor creates/stops/deletes environments
 * through the service, nor runs the dev-graph promotion round trip with in-process maker tokens. That composition was the
 * subject under test and belongs to pragmatic-platform-admin (see retired-to-console-repo.md). The operator identity now
 * comes from the backend the E2E_CONSOLES_* variables of console-target.ts point at (ServerRuntime.Operator()).
 *
 *   npx tsx src/smoke/control-plane-smoke.ts
 *
 * Operator half (only when the E2E_CONSOLES_PLATFORM_URL / _OPERATOR_EMAIL / _OPERATOR_PASSWORD_FILE variables are set,
 * else printed SKIP): an unauthenticated `GET /api/environments` answers 401; operator login yields a session; the
 * authenticated list carries the environment named by E2E_CPS_ENV_NAME as Running with the Runtime type (the routes
 * src/e2e/consoles/tests/environment-service.test.ts is grounded on).
 *
 * Filesystem/loopback probes (e2e-owned, keep): when E2E_CPS_DATA_DIR names the data directory of the stack the backend seam
 * launched, the provisioned `provisioned-secrets.json` of the environment gives the admin password, which signs in to the
 * environment and checks the four demo principals plus the admin are seeded over the admin protocol; /healthz answers on the
 * environment's listed loopback port. With no data directory (a remote or standing server) the credential probe is a named skip.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { AdminProtocol, WsMessageSocket, WebSocketMessageReader, WebSocketMessageWriter, createMessageConnection, NullLogger } from '@pragmatic-tech-ai/pragmatic-protocol'
import { ConsoleTarget, ConsoleTargetEnv } from '../e2e/consoles/console-target.js'
import type { OperatorApiClient } from '../runtime/server/operator-api-client.js'
import { ServerRuntime } from '../runtime/server/server-runtime.js'
import { EnvStatus, EnvType } from '../runtime/wire/wire-types.js'

/** The seeded environment's admin sign-in, as the environment's own HTTP login endpoint and admin WebSocket see it. */
class EnvAdminProbe
{
    private static readonly LoginPath = '/auth/login?environment='
    private static readonly WsQuery = '/?environment='
    private static readonly MethodPost = 'POST'
    private static readonly ContentTypeHeader = 'Content-Type'
    private static readonly JsonContentType = 'application/json'
    private static readonly AuthorizationHeader = 'Authorization'
    private static readonly BearerPrefix = 'Bearer '
    private static readonly OpenEvent = 'open'
    private static readonly ErrorEvent = 'error'
    private static readonly LoginFailedPrefix = 'environment login failed with HTTP '
    private static readonly MissingTokenMessage = 'environment login response contained no token'

    public constructor(private readonly httpBase: string, private readonly wsBase: string, private readonly tenantId: string)
    {
    }

    public async Login(email: string, password: string): Promise<string>
    {
        const C = EnvAdminProbe
        const response = await fetch(this.httpBase + C.LoginPath + encodeURIComponent(this.tenantId), {
            method: C.MethodPost,
            headers: { [C.ContentTypeHeader]: C.JsonContentType },
            body: JSON.stringify({ email, password }),
        })
        const text = await response.text()
        if (!response.ok)
        {
            throw new Error(C.LoginFailedPrefix + String(response.status))
        }
        const token = (JSON.parse(text) as { token?: unknown }).token
        if (typeof token !== 'string' || token === '')
        {
            throw new Error(C.MissingTokenMessage)
        }
        return token
    }

    /** The admin protocol principals and e-mails of the environment's accounts, read as the signed-in admin. */
    public async Accounts(token: string): Promise<{ principalIds: Set<string>; emails: Set<string> }>
    {
        const C = EnvAdminProbe
        const ws = new WebSocket(this.wsBase + C.WsQuery + encodeURIComponent(this.tenantId), { headers: { [C.AuthorizationHeader]: C.BearerPrefix + token } })
        await new Promise<void>((resolve, reject) =>
        {
            ws.once(C.OpenEvent, () => resolve())
            ws.once(C.ErrorEvent, reject)
        })
        const socket = new WsMessageSocket(ws)
        const conn = createMessageConnection(new WebSocketMessageReader(socket), new WebSocketMessageWriter(socket), NullLogger)
        conn.listen()
        try
        {
            const accounts = await conn.sendRequest(AdminProtocol.ListAccounts, undefined)
            return { principalIds: new Set(accounts.map(a => a.principalId)), emails: new Set(accounts.map(a => a.email)) }
        }
        finally
        {
            conn.dispose()
        }
    }
}

export class ControlPlaneSmoke
{
    private static readonly EnvNameEnv = 'E2E_CPS_ENV_NAME'
    private static readonly DataDirEnv = 'E2E_CPS_DATA_DIR'
    private static readonly TenantIdEnv = 'E2E_CPS_TENANT_ID'
    private static readonly DefaultTenantId = 'contoso'
    private static readonly OperatorVars: readonly string[] = [ConsoleTargetEnv.PlatformUrl, ConsoleTargetEnv.OperatorEmail, ConsoleTargetEnv.OperatorPasswordFile]
    private static readonly LoopbackHttp = 'http://127.0.0.1:'
    private static readonly HttpPrefix = 'http://localhost:'
    private static readonly WsPrefix = 'ws://localhost:'
    private static readonly HealthPath = '/healthz'
    private static readonly EnvironmentsPath = '/api/environments'
    private static readonly MethodGet = 'GET'
    private static readonly StatusOk = 200
    private static readonly StatusUnauthorized = 401
    private static readonly SecretsFile = 'provisioned-secrets.json'
    private static readonly Utf8 = 'utf8'
    private static readonly NameKey = 'name'
    private static readonly StatusKey = 'status'
    private static readonly TypeKey = 'type'
    private static readonly HostPortKey = 'hostPort'
    private static readonly AdminEmail = 'admin@contoso.test'
    private static readonly AdminPwKey = 'contoso-admin-pw'
    private static readonly DemoPrincipals: readonly string[] = ['rep-boston', 'rep-atlanta', 'manager-north', 'finance']
    private static readonly PassTag = 'PASS '
    private static readonly FailTag = 'FAIL '
    private static readonly SkipTag = 'SKIP '
    private static readonly DetailSep = ' -- '
    private static readonly OverallPass = 'OVERALL PASS'
    private static readonly OverallFail = 'OVERALL FAIL'
    private static readonly CrashPrefix = 'smoke crashed: '
    private static readonly EnvNameMissing = 'set E2E_CPS_ENV_NAME to the name of a provisioned Runtime (Template.DemoContoso) environment'
    private static readonly StatusWord = ' status='
    private static readonly ListedWord = ' listed='
    private static readonly MissingOpen = ' missing=['
    private static readonly MissingClose = '] admin='
    private static readonly Comma = ','
    private static readonly EmptyString = ''
    private static readonly SkipNoOperator = ' -- E2E_CONSOLES_* operator variables not set (console-target.ts)'
    private static readonly SkipNoDataDir = ' -- E2E_CPS_DATA_DIR not set (no filesystem access to the stack the backend seam launched)'
    private static readonly SkipNoPort = ' -- the platform list did not give the environment a hostPort'
    private static readonly Labels = {
        Gate401: 'control plane: unauthenticated request returns 401',
        Login: 'control plane: operator login yields a session',
        ListedRunning: 'demo-contoso: platform list shows the environment Running with the Runtime type',
        HealthDemo: 'demo-contoso: /healthz returns 200',
        SeededDemo: 'demo-contoso: four demo principals plus admin seeded',
        AdminPw: 'demo-contoso: provisioned admin password is present',
    }
    private static readonly Skips: readonly string[] = [
        'purpose: environments.json purpose Development(0)/Runtime(1) -- needs an environment DTO `purpose` field (the list/get DTO exposes `type`, asserted above, not `purpose`; see environment-service.test.ts DtoKeys)',
        'dev-blank + demo-contoso lifecycle: Create/Start/Stop/Delete/"no longer listed" -- no e2e bring-up API for the docker stack here; the API Create/Stop/Start/Delete/409 half is covered by environment-service.test.ts',
        'promotion round trip: dev graph create, maker-token contribute, promote into a runtime env, loaded-graph, Cypher read, re-promote, env-app Viewer read -- needs a maker-token issuance endpoint (AdminIssueMakerToken was in-process only) and a graph-contribute target; routes /api/environments/<name>/graphs, /promote, /loaded-graph exist but cannot be driven black-box without the maker token',
    ]

    private failed = false

    public static async Main(): Promise<void>
    {
        const ok = await new ControlPlaneSmoke().Run()
        console.log(ok ? ControlPlaneSmoke.OverallPass : ControlPlaneSmoke.OverallFail)
        process.exit(ok ? 0 : 1)
    }

    public async Run(): Promise<boolean>
    {
        const S = ControlPlaneSmoke
        const name = process.env[S.EnvNameEnv]
        if (name === undefined || name === S.EmptyString)
        {
            console.log(S.CrashPrefix + S.EnvNameMissing)
            return false
        }
        try
        {
            const hostPort = await this.OperatorHalf(name)
            if (hostPort !== undefined)
            {
                await this.CheckHealth(S.Labels.HealthDemo, hostPort)
            }
            await this.CheckSeeded(name, hostPort)
            for (const skip of S.Skips)
            {
                console.log(S.SkipTag + skip)
            }
        }
        catch (err)
        {
            this.failed = true
            console.log(S.CrashPrefix + (err instanceof Error ? err.message : String(err)))
        }
        return !this.failed
    }

    /** The 401 gate, operator login and the listed record; returns the listed loopback port (undefined when not reachable via the API). */
    private async OperatorHalf(name: string): Promise<number | undefined>
    {
        const S = ControlPlaneSmoke
        const target = new ConsoleTarget()
        if (target.SkipUnless(S.OperatorVars) !== false)
        {
            console.log(S.SkipTag + S.Labels.Gate401 + S.SkipNoOperator)
            console.log(S.SkipTag + S.Labels.Login + S.SkipNoOperator)
            console.log(S.SkipTag + S.Labels.ListedRunning + S.SkipNoOperator)
            return undefined
        }
        const unauthenticated = new ServerRuntime(target.Value(ConsoleTargetEnv.PlatformUrl)).Operator()
        const gated = await unauthenticated.Call(S.MethodGet, S.EnvironmentsPath)
        this.Expect(S.Labels.Gate401, gated.status === S.StatusUnauthorized, S.StatusWord + String(gated.status))
        let operator: OperatorApiClient
        try
        {
            operator = await target.OperatorJson()
        }
        catch (err)
        {
            this.Expect(S.Labels.Login, false, err instanceof Error ? err.message : String(err))
            return undefined
        }
        this.Expect(S.Labels.Login, true)
        const answer = await operator.CallJson(S.MethodGet, S.EnvironmentsPath)
        const listed = Array.isArray(answer.json) ? (answer.json as Record<string, unknown>[]).find(e => e[S.NameKey] === name) : undefined
        const ok = answer.status === S.StatusOk && listed?.[S.StatusKey] === EnvStatus.Running && listed[S.TypeKey] === EnvType.Runtime
        this.Expect(S.Labels.ListedRunning, ok, S.StatusWord + String(answer.status) + S.ListedWord + JSON.stringify(listed))
        const port = listed?.[S.HostPortKey]
        return typeof port === 'number' ? port : undefined
    }

    /** Keep: reads the provisioned admin password from the stack's data dir, signs in to the environment and lists the seeded accounts. */
    private async CheckSeeded(name: string, hostPort: number | undefined): Promise<void>
    {
        const S = ControlPlaneSmoke
        const dataDir = process.env[S.DataDirEnv]
        if (dataDir === undefined || dataDir === S.EmptyString)
        {
            console.log(S.SkipTag + S.Labels.SeededDemo + S.SkipNoDataDir)
            return
        }
        if (hostPort === undefined)
        {
            console.log(S.SkipTag + S.Labels.SeededDemo + S.SkipNoPort)
            return
        }
        const secrets = JSON.parse(readFileSync(join(dataDir, name, S.SecretsFile), S.Utf8)) as Record<string, string>
        const adminPw = secrets[S.AdminPwKey]
        if (adminPw === undefined)
        {
            this.Expect(S.Labels.AdminPw, false, S.AdminPwKey)
            return
        }
        const tenantId = process.env[S.TenantIdEnv] ?? S.DefaultTenantId
        const probe = new EnvAdminProbe(S.HttpPrefix + String(hostPort), S.WsPrefix + String(hostPort), tenantId)
        const accounts = await probe.Accounts(await probe.Login(S.AdminEmail, adminPw))
        const missing = S.DemoPrincipals.filter(p => !accounts.principalIds.has(p))
        const hasAdmin = accounts.emails.has(S.AdminEmail)
        this.Expect(S.Labels.SeededDemo, missing.length === 0 && hasAdmin, S.MissingOpen + missing.join(S.Comma) + S.MissingClose + String(hasAdmin))
    }

    private async CheckHealth(label: string, hostPort: number): Promise<void>
    {
        const S = ControlPlaneSmoke
        const response = await fetch(S.LoopbackHttp + String(hostPort) + S.HealthPath)
        this.Expect(label, response.status === S.StatusOk, S.StatusWord + String(response.status))
    }

    private Expect(label: string, ok: boolean, detail: string = ''): void
    {
        if (!ok)
        {
            this.failed = true
        }
        const suffix = ok || detail === '' ? '' : ControlPlaneSmoke.DetailSep + detail
        console.log((ok ? ControlPlaneSmoke.PassTag : ControlPlaneSmoke.FailTag) + label + suffix)
    }

    /** True when this module is the process entry point (not when imported). */
    public static IsEntryPoint(): boolean
    {
        return process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]
    }
}

if (ControlPlaneSmoke.IsEntryPoint())
{
    await ControlPlaneSmoke.Main()
}
