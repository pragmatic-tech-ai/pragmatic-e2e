/**
 * GATED live PROBE smoke for the Plexus desktop sign-in + relay surface. NOT a *.test.ts and NOT in any test glob.
 *
 *   npx tsx src/smoke/desktop-sign-in-smoke.ts
 *
 * Probe-only (migrate-and-retire ruling): it no longer composes KubectlCli / ClusterTunnelPool / EnvironmentEndpoints /
 * EnvironmentService / UserSeeder / AdminProxy / WsAdminConnector in-process (that composition was the subject under test
 * and belongs to pragmatic-platform-admin / pragmatic-tenant-admin; see retired-to-console-repo.md).
 *
 * Plain HTTP checks against a RUNNING control plane (operator listener http://localhost:7000, tenant plane
 * http://127.0.0.1:7002; override with PRAGMATIC_SMOKE_OPERATOR_URL / PRAGMATIC_SMOKE_TENANT_URL): desktop discovery
 * (found / unknown / Origin refused), sign-in begin (authorize URL), and the unauthenticated refusals of targets and the
 * relay upgrade. The owner email is discovered from the e2e-owned platform data dir (registry.json + tenants.json) ONLY
 * when E2E_DESKTOP_DATA_DIR_PROBE is set (a local stack); otherwise E2E_CONSOLES_OWNER_EMAIL names it; with neither, the
 * owner-dependent checks are a named skip (a remote server has no readable data dir).
 *
 * Platform-admin API half (only when the E2E_CONSOLES_* platform + operator variables of console-target.ts are set): the
 * target environment is present in the operator list `GET /api/environments` (route grounded on
 * src/e2e/consoles/tests/environment-service.test.ts).
 *
 * Named skips: the desktop sign-in flow itself (IdP login, complete, relay graph list/delete, sign-out; class b, handed to
 * the Task 10 client runtime) and the maker-token mint + scope probe (needs a maker-token issue endpoint; the mint lived in
 * the in-process EnvironmentService).
 *
 * Only statuses and counts are printed: never tokens, passwords, emails or secret content.
 */
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { createServer, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { DevStackFolders } from '../dev/dev-stack-folders.js'
import { ConsoleTarget, ConsoleTargetEnv } from '../e2e/consoles/console-target.js'

type HttpResult = { status: number; body: string; location?: string }

/** The smoke driver. Every check prints one `ok` / `FAIL` / `skip` line; the process exit code is the overall verdict. */
export class DesktopSignInSmoke
{
    private static readonly OperatorUrlEnv = 'PRAGMATIC_SMOKE_OPERATOR_URL'
    private static readonly TenantUrlEnv = 'PRAGMATIC_SMOKE_TENANT_URL'
    private static readonly DataDirProbeEnv = 'E2E_DESKTOP_DATA_DIR_PROBE'
    private static readonly DefaultOperatorUrl = 'http://localhost:7000'
    private static readonly DefaultTenantUrl = 'http://127.0.0.1:7002'
    private static readonly TenantsFile = 'tenants.json'
    private static readonly RegistryFile = 'registry.json'
    private static readonly TargetEnvName = 'training2'
    private static readonly Utf8 = 'utf8'
    private static readonly Loopback = '127.0.0.1'
    private static readonly CallbackPath = '/pragmatic-desktop/callback'
    private static readonly DiscoverPath = '/api/desktop/discover'
    private static readonly BeginPath = '/desktop/sign-in/begin'
    private static readonly TargetsPath = '/desktop/targets'
    private static readonly RelayPath = '/desktop/relay'
    private static readonly EnvListPath = '/api/environments'
    private static readonly JsonType = 'application/json'
    private static readonly OriginHeaderValue = 'http://evil.example'
    private static readonly UnknownEmail = 'nobody-at-all@unknown.invalid'
    private static readonly ClientIdMarker = 'client_id=pragmatic-desktop'
    private static readonly PkceMarker = 'code_challenge_method=S256'
    private static readonly Base64Url = 'base64url'
    private static readonly Base64 = 'base64'
    private static readonly Sha256 = 'sha256'
    private static readonly VerifierBytes = 32
    private static readonly WsKeyBytes = 16
    private static readonly RequestTimeoutMs = 15000
    private static readonly StatusOk = 200
    private static readonly MethodGet = 'GET'
    private static readonly MethodPost = 'POST'
    private static readonly HeaderContentType = 'content-type'
    private static readonly HeaderOrigin = 'origin'
    private static readonly HeaderConnection = 'connection'
    private static readonly HeaderUpgrade = 'upgrade'
    private static readonly HeaderWsVersion = 'sec-websocket-version'
    private static readonly HeaderWsKey = 'sec-websocket-key'
    private static readonly UpgradeValue = 'Upgrade'
    private static readonly WebsocketValue = 'websocket'
    private static readonly WsVersionValue = '13'
    private static readonly Http = 'http://'
    private static readonly EnvQuery = '?environment='
    private static readonly ActionContribute = '&action=contribute'
    private static readonly Colon = ':'
    private static readonly Empty = ''
    private static readonly EmailField = 'email'
    private static readonly NameKey = 'name'
    private static readonly EventError = 'error'
    private static readonly EventTimeout = 'timeout'
    private static readonly EventResponse = 'response'
    private static readonly EventUpgrade = 'upgrade'
    private static readonly EventData = 'data'
    private static readonly EventEnd = 'end'
    private static readonly TimeoutMessage = 'request timed out'
    private static readonly OkPrefix = 'ok    '
    private static readonly FailPrefix = 'FAIL  '
    private static readonly SkipPrefix = 'skip  '
    private static readonly Overall = 'OVERALL '
    private static readonly Pass = 'PASS'
    private static readonly Fail = 'FAIL'
    private static readonly UnexpectedLabel = 'unexpected error during the smoke run, error name '
    private static readonly BeginNoUrlLabel = 'begin returned 200 without an authorize URL'
    private static readonly LabelDiscoverKnown = 'discover known owner -> 200 with at least one tenant, found '
    private static readonly LabelDiscoverUnknown = 'discover unknown email -> 404, got '
    private static readonly LabelDiscoverOrigin = 'discover with Origin -> 403, got '
    private static readonly LabelBegin = 'begin -> 200 with an authorize URL carrying client_id and S256, status '
    private static readonly LabelAuthorizeHost = ', authorize host '
    private static readonly LabelTargets401 = 'targets without bearer -> 401, got '
    private static readonly LabelRelay401 = 'relay upgrade without bearer -> 401, got '
    private static readonly LabelEnvOnRecord = 'target environment is present in the platform-admin environment list'
    private static readonly SkipNoOwner = 'owner-dependent discovery/begin checks: no owner email (set E2E_CONSOLES_OWNER_EMAIL, or E2E_DESKTOP_DATA_DIR_PROBE=1 for a local stack with a readable platform data dir; a remote server has no data dir)'
    private static readonly SkipNoApi = 'environment presence via the platform-admin list: E2E_CONSOLES_* platform + operator variables not set (console-target.ts)'
    private static readonly SkipSignIn = 'HANDED TO TASK 10 client-runtime suite (b): the desktop sign-in flow (IdP login redirect to the loopback callback, complete, targets with bearer, relay graph list/delete refusal, sign-out) is a client-runtime outcome; the unauthenticated HTTP surface is asserted above'
    private static readonly SkipMakerToken = 'maker-token mint + scope refusal over the environment socket: needs an e2e maker-token issue / env-admin credential endpoint (the mint was EnvironmentService.AdminIssueMakerToken in-process, retired to pragmatic-platform-admin; see retired-to-console-repo.md)'
    private static readonly ApiVars: readonly string[] = [ConsoleTargetEnv.PlatformUrl, ConsoleTargetEnv.OperatorEmail, ConsoleTargetEnv.OperatorPasswordFile]

    private failures = 0
    private readonly operatorUrl = process.env[DesktopSignInSmoke.OperatorUrlEnv] ?? DesktopSignInSmoke.DefaultOperatorUrl
    private readonly tenantUrl = process.env[DesktopSignInSmoke.TenantUrlEnv] ?? DesktopSignInSmoke.DefaultTenantUrl
    private readonly dataRoot = DevStackFolders.DataRoot(process.env)

    public static async Main(): Promise<void>
    {
        const smoke = new DesktopSignInSmoke()
        try
        {
            await smoke.RunHttp()
            await smoke.RunEnvironmentPresence()
            smoke.Skip(DesktopSignInSmoke.SkipSignIn)
            smoke.Skip(DesktopSignInSmoke.SkipMakerToken)
        }
        catch (err)
        {
            smoke.Check(DesktopSignInSmoke.UnexpectedLabel + DesktopSignInSmoke.SafeName(err), false)
        }
        console.log(DesktopSignInSmoke.Overall + (smoke.failures === 0 ? DesktopSignInSmoke.Pass : DesktopSignInSmoke.Fail))
        process.exit(smoke.failures === 0 ? 0 : 1)
    }

    /** Only the error class name is logged: messages can quote request or secret material. */
    private static SafeName(err: unknown): string
    {
        return err instanceof Error ? err.name : typeof err
    }

    private Check(label: string, ok: boolean): boolean
    {
        console.log((ok ? DesktopSignInSmoke.OkPrefix : DesktopSignInSmoke.FailPrefix) + label)
        if (!ok)
        {
            this.failures++
        }
        return ok
    }

    private Skip(label: string): void
    {
        console.log(DesktopSignInSmoke.SkipPrefix + label)
    }

    // ---------------------------------------------------------------- HTTP surface

    private async RunHttp(): Promise<void>
    {
        const S = DesktopSignInSmoke
        const ownerEmail = this.OwnerEmailOfTarget()
        if (ownerEmail === undefined)
        {
            this.Skip(S.SkipNoOwner)
        }
        else
        {
            await this.CheckDiscoverAndBegin(ownerEmail)
        }
        const targets = await this.Request(this.tenantUrl + S.TargetsPath, S.MethodGet)
        this.Check(S.LabelTargets401 + String(targets.status), targets.status === 401)
        const relay = await this.RelayUpgrade(S.RelayPath + S.EnvQuery + S.TargetEnvName + S.ActionContribute)
        this.Check(S.LabelRelay401 + String(relay), relay === 401)
    }

    private async CheckDiscoverAndBegin(ownerEmail: string): Promise<void>
    {
        const S = DesktopSignInSmoke
        const found = await this.PostJson(this.operatorUrl + S.DiscoverPath, { [S.EmailField]: ownerEmail })
        const tenants = found.status === S.StatusOk ? (JSON.parse(found.body) as { tenants?: { id: string }[] }).tenants ?? [] : []
        this.Check(S.LabelDiscoverKnown + String(tenants.length), found.status === S.StatusOk && tenants.length > 0)
        const unknown = await this.PostJson(this.operatorUrl + S.DiscoverPath, { [S.EmailField]: S.UnknownEmail })
        this.Check(S.LabelDiscoverUnknown + String(unknown.status), unknown.status === 404)
        const withOrigin = await this.PostJson(this.operatorUrl + S.DiscoverPath, { [S.EmailField]: ownerEmail }, { [S.HeaderOrigin]: S.OriginHeaderValue })
        this.Check(S.LabelDiscoverOrigin + String(withOrigin.status), withOrigin.status === 403)

        const tenantId = tenants[0]?.id
        const verifier = randomBytes(S.VerifierBytes).toString(S.Base64Url)
        const challenge = createHash(S.Sha256).update(verifier).digest(S.Base64Url)
        const listener = await this.OpenLoopbackListener()
        try
        {
            const redirectUri = S.Http + S.Loopback + S.Colon + String(listener.port) + S.CallbackPath
            const begin = await this.PostJson(this.tenantUrl + S.BeginPath, { tenantId, redirectUri, bindingChallenge: challenge })
            const url = begin.status === S.StatusOk ? (JSON.parse(begin.body) as { authorizeUrl?: string }).authorizeUrl : undefined
            const shaped = url !== undefined && url.includes(S.ClientIdMarker) && url.includes(S.PkceMarker)
            this.Check(S.LabelBegin + String(begin.status) + (url === undefined ? S.Empty : S.LabelAuthorizeHost + new URL(url).host), shaped)
            if (begin.status === S.StatusOk && url === undefined)
            {
                this.Check(S.BeginNoUrlLabel, false)
            }
        }
        finally
        {
            listener.close()
        }
    }

    // ---------------------------------------------------------------- platform-admin API: environment record present

    /** The target environment is in the operator list (migrated from EnvironmentRegistry.Get): `GET /api/environments`. */
    private async RunEnvironmentPresence(): Promise<void>
    {
        const S = DesktopSignInSmoke
        const target = new ConsoleTarget()
        if (target.SkipUnless(S.ApiVars) !== false)
        {
            this.Skip(S.SkipNoApi)
            return
        }
        const operator = await target.OperatorJson()
        const listed = await operator.CallJson(S.MethodGet, S.EnvListPath)
        const present = listed.status === S.StatusOk && Array.isArray(listed.json) && (listed.json as Record<string, unknown>[]).some(e => e[S.NameKey] === S.TargetEnvName)
        this.Check(S.LabelEnvOnRecord, present)
    }

    /**
     * The owner email of the tenant that owns the target environment. E2E_CONSOLES_OWNER_EMAIL names it directly; otherwise
     * the e2e-owned platform data dir probe (registry.json + tenants.json) when E2E_DESKTOP_DATA_DIR_PROBE is set. Never printed.
     */
    private OwnerEmailOfTarget(): string | undefined
    {
        const S = DesktopSignInSmoke
        const configured = new ConsoleTarget().Value(ConsoleTargetEnv.OwnerEmail)
        if (configured !== S.Empty)
        {
            return configured
        }
        if ((process.env[S.DataDirProbeEnv] ?? S.Empty) === S.Empty)
        {
            return undefined
        }
        const registry = JSON.parse(readFileSync(join(this.dataRoot, S.RegistryFile), S.Utf8)) as { environments: Record<string, { tenantId: string }> }
        const tenants = JSON.parse(readFileSync(join(this.dataRoot, S.TenantsFile), S.Utf8)) as { tenants: Record<string, { ownerEmail?: string }> }
        return tenants.tenants[registry.environments[S.TargetEnvName]?.tenantId ?? S.Empty]?.ownerEmail
    }

    private OpenLoopbackListener(): Promise<{ port: number; close(): void }>
    {
        return new Promise((resolve, reject) =>
        {
            const server = createServer(socket => socket.destroy())
            server.once(DesktopSignInSmoke.EventError, reject)
            server.listen(0, DesktopSignInSmoke.Loopback, () => resolve({ port: (server.address() as AddressInfo).port, close: () => server.close() }))
        })
    }

    private PostJson(url: string, body: unknown, headers: Record<string, string> = {}): Promise<HttpResult>
    {
        return this.Request(url, DesktopSignInSmoke.MethodPost, { [DesktopSignInSmoke.HeaderContentType]: DesktopSignInSmoke.JsonType, ...headers }, JSON.stringify(body))
    }

    private Request(url: string, method: string, headers: Record<string, string> = {}, body?: string): Promise<HttpResult>
    {
        const S = DesktopSignInSmoke
        return new Promise((resolve, reject) =>
        {
            const req = request(url, { method, headers, timeout: S.RequestTimeoutMs }, res =>
            {
                const chunks: Buffer[] = []
                res.on(S.EventData, c => chunks.push(c as Buffer))
                res.on(S.EventEnd, () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString(S.Utf8), location: res.headers.location }))
            })
            req.on(S.EventTimeout, () => req.destroy(new Error(S.TimeoutMessage)))
            req.on(S.EventError, reject)
            req.end(body)
        })
    }

    /** A bearer-less WebSocket upgrade attempt: resolves with the plain HTTP status that refused it (0 if it upgraded). */
    private RelayUpgrade(path: string): Promise<number>
    {
        const S = DesktopSignInSmoke
        return new Promise((resolve, reject) =>
        {
            const req = request(this.tenantUrl + path, {
                timeout: S.RequestTimeoutMs,
                headers: {
                    [S.HeaderConnection]: S.UpgradeValue,
                    [S.HeaderUpgrade]: S.WebsocketValue,
                    [S.HeaderWsVersion]: S.WsVersionValue,
                    [S.HeaderWsKey]: randomBytes(S.WsKeyBytes).toString(S.Base64),
                },
            })
            req.on(S.EventTimeout, () => req.destroy(new Error(S.TimeoutMessage)))
            req.on(S.EventResponse, res =>
            {
                res.resume()
                resolve(res.statusCode ?? 0)
            })
            req.on(S.EventUpgrade, (_res, socket) =>
            {
                socket.destroy()
                resolve(0)
            })
            req.on(S.EventError, reject)
            req.end()
        })
    }
}

await DesktopSignInSmoke.Main()
