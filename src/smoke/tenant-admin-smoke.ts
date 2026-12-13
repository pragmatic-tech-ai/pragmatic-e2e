/**
 * GATED real-cluster PROBE smoke for an already-deployed tenant-admin console. OPERATOR-RUN ONLY: NOT a *.test.ts, NOT part of
 * `tsx --test` / `npm test`, never executed by CI.
 *
 * Probe-only (migrate-and-retire ruling): it no longer composes a platform in-process (directory, deployment registry, agent
 * channel host, TenantAdminBootstrap), applies a bootstrap, or seeds a console session straight into the console's Postgres via
 * TenantPlaneComposer/TenantSessions/SqlSessionRepository. That composition was the subject under test and belongs to
 * pragmatic-tenant-admin (see retired-to-console-repo.md). It probes a RUNNING tenant-admin console on the smoke cluster (see
 * SmokeCluster), selected by:
 *
 *   E2E_TA_TENANT_ID     the tenant whose tenant-admin Deployment is running (required)
 *   E2E_TA_BASE_DOMAIN   the tenant plane's base domain; the Host header is <tenant>.<baseDomain> (default tenants.smoke.test)
 *   E2E_TA_HIVE_ID + E2E_TA_ADOPT_VERSION   (API half) the hive and the gated version the owner adopts through the console
 *
 *   npx tsx src/smoke/tenant-admin-smoke.ts
 *
 * kubectl probes (keep): the tenant-admin Deployment rolls out ready; through a port-forward GET / serves the SPA (200 html) and
 * the unauthenticated /tenant-auth/session and /tenant-api/hives answer 401.
 *
 * API half (a), only when E2E_CONSOLES_* (see ConsoleTarget) plus the E2E_TA_HIVE_ID / E2E_TA_ADOPT_VERSION pair are set, else a
 * printed SKIP: the tenant owner (real sign-in through the runtime) lists /tenant-api/hives and /tenant-api/manifests (200), adopts
 * the version via POST /tenant-api/hives/<id>/target (204), and the platform operator API (GET /api/hives/<id>/rollout) records it as
 * the hive target. Session 401/200 behaviour and /tenant-api/environments are already covered by console-owner-resets.test.ts.
 *
 * Named skips: the seeded-session bypass is gone (sign-in is the client runtime's, class b: the owner signs in as a person would);
 * hive / manifest / environment list CONTENTS (the owner API answers JSON objects only, a list route answers an array: needs an
 * array-capable tenant owner client); environment creation (no create route on the tenant plane).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { KubectlCli, KubectlError, NodeExecFile } from '@pragmatic-tech-ai/pragmatic-kube'
import { ConsoleTarget, ConsoleTargetEnv } from '../e2e/consoles/console-target.js'
import { SmokeCluster } from './smoke-cluster.js'

type HttpResult = { status: number; headers: Record<string, string | string[] | undefined>; text: string }

export class TenantAdminSmoke
{
    private static readonly TenantEnv = 'E2E_TA_TENANT_ID'
    private static readonly BaseDomainEnv = 'E2E_TA_BASE_DOMAIN'
    private static readonly HiveEnv = 'E2E_TA_HIVE_ID'
    private static readonly AdoptVersionEnv = 'E2E_TA_ADOPT_VERSION'
    private static readonly DefaultBaseDomain = 'tenants.smoke.test'
    private static readonly EmptyString = ''
    private static readonly Dot = '.'
    private static readonly Space = ' '
    private static readonly Comma = ', '

    /** Names mirrored from the tenant-admin workload naming (the console repo renders them). */
    private static readonly SystemNamespace = 'pragmatic-system'
    private static readonly TenantAdminPrefix = 'pragmatic-tenant-admin-'
    private static readonly TenantPlanePort = 8443
    private static readonly SeedContainer = 'seed'
    private static readonly TenantAdminContainer = 'tenant-admin'

    private static readonly Kubectl = 'kubectl'
    private static readonly ContextFlag = '--context'
    private static readonly NamespaceFlag = '-n'
    private static readonly GetVerb = 'get'
    private static readonly LogsVerb = 'logs'
    private static readonly PortForwardVerb = 'port-forward'
    private static readonly ContainerFlag = '-c'
    private static readonly TailFlag = '--tail=60'
    private static readonly PodKind = 'pod'
    private static readonly DeploymentPrefix = 'deploy/'
    private static readonly ServicePrefix = 'svc/'
    private static readonly ForwardingReady = 'Forwarding from'
    private static readonly LoopbackHost = '127.0.0.1'
    private static readonly HttpPrefix = 'http://'
    private static readonly PortSep = ':'
    private static readonly HostHeader = 'Host'
    private static readonly ContentTypeResponseHeader = 'content-type'
    private static readonly HtmlWord = 'text/html'
    private static readonly MethodGet = 'GET'
    private static readonly MethodPost = 'POST'
    private static readonly RootPath = '/'
    private static readonly SessionPath = '/tenant-auth/session'
    private static readonly HivesPath = '/tenant-api/hives'
    private static readonly ManifestsPath = '/tenant-api/manifests'
    private static readonly HivesPrefix = '/tenant-api/hives/'
    private static readonly TargetSuffix = '/target'
    private static readonly VersionKey = 'version'
    private static readonly OperatorRolloutPrefix = '/api/hives/'
    private static readonly OperatorRolloutSuffix = '/rollout'
    private static readonly TargetVersionKey = 'targetVersion'
    private static readonly DataEvent = 'data'
    private static readonly ErrorEvent = 'error'
    private static readonly EndEvent = 'end'
    private static readonly StatusOk = 200
    private static readonly StatusNoContent = 204
    private static readonly StatusUnauthorized = 401
    private static readonly ForwardTimeoutMs = 30000
    private static readonly StatusWord = ' status='
    private static readonly DetailSep = ' -- '

    private static readonly PassTag = 'PASS '
    private static readonly FailTag = 'FAIL '
    private static readonly SkipTag = 'SKIP '
    private static readonly InfoTag = 'INFO '
    private static readonly TeardownWarning = 'WARN best-effort diagnostics failed for '
    private static readonly OverallPass = 'OVERALL PASS'
    private static readonly OverallFail = 'OVERALL FAIL'
    private static readonly CrashPrefix = 'smoke crashed: '
    private static readonly MissingConfigPrefix = 'tenant-admin smoke not configured; set '
    private static readonly ForwardTimeoutMessage = 'kubectl port-forward did not become ready'
    private static readonly InfoPods = 'pods:\n'
    private static readonly InfoSeedLogs = 'seed init container logs (tail):\n'
    private static readonly InfoAdminLogs = 'tenant-admin logs (tail):\n'
    private static readonly SkipApiHalf = 'API half (owner lists hives/manifests, adopts, platform records target): not configured; set '
    private static readonly SkipSeededSession = 'seeded-session bypass retired: owner sign-in is the client runtime\'s (class b), exercised by the console tests through the runtime sign-in; no test-only session endpoint exists'
    private static readonly SkipListContents = 'hive / manifest list contents: needs an array-capable tenant owner client (the owner API answers JSON objects only)'
    private static readonly SkipEnvironmentCreate = 'environment creation: the tenant plane exposes no create route (needs a hive-bound bring-up API)'
    private static readonly Labels = {
        Rollout: 'k8s: the tenant-admin Deployment is rolled out ready',
        SpaServed: 'serves: GET / returns 200 html (the tenant-portal SPA)',
        SessionGate: 'serves: /tenant-auth/session without a cookie returns 401',
        ApiGate: 'serves: /tenant-api/hives without a cookie returns 401',
        Hives: 'tenant-api: owner GET /hives returns 200',
        Manifests: 'tenant-api: owner GET /manifests returns 200',
        Adopt: 'tenant-api: owner POST /hives/:id/target adopts the version (204)',
        Recorded: 'platform: GET /api/hives/:id/rollout records the adopted version as the hive target',
    }

    private failed = false
    private readonly forwards: ChildProcess[] = []
    private readonly exec = new NodeExecFile()
    private readonly context = SmokeCluster.Context()
    private readonly target = new ConsoleTarget()

    public static async Main(): Promise<void>
    {
        const smoke = new TenantAdminSmoke()
        const ok = await smoke.Run()
        console.log(ok ? TenantAdminSmoke.OverallPass : TenantAdminSmoke.OverallFail)
        process.exit(ok ? 0 : 1)
    }

    public async Run(): Promise<boolean>
    {
        const S = TenantAdminSmoke
        const tenantId = process.env[S.TenantEnv]?.trim() ?? S.EmptyString
        if (tenantId === S.EmptyString)
        {
            console.log(S.CrashPrefix + S.MissingConfigPrefix + S.TenantEnv)
            return false
        }
        const admin = S.TenantAdminPrefix + tenantId
        try
        {
            if (await this.CheckRollout(admin))
            {
                const port = await this.StartForward(S.ServicePrefix + admin, S.TenantPlanePort)
                await this.CheckUnauthenticated(port, this.TenantHost(tenantId))
            }
            await this.CheckApiHalf()
            console.log(S.SkipTag + S.SkipSeededSession)
            console.log(S.SkipTag + S.SkipListContents)
            console.log(S.SkipTag + S.SkipEnvironmentCreate)
        }
        catch (err)
        {
            this.failed = true
            console.log(S.CrashPrefix + KubectlError.Redact(err instanceof Error ? err.message : String(err)))
        }
        finally
        {
            await this.Diagnose(admin)
            for (const forward of this.forwards)
            {
                forward.kill()
            }
        }
        return !this.failed
    }

    private TenantHost(tenantId: string): string
    {
        const S = TenantAdminSmoke
        const domain = process.env[S.BaseDomainEnv]?.trim() || S.DefaultBaseDomain
        return tenantId + S.Dot + domain
    }

    private async CheckRollout(admin: string): Promise<boolean>
    {
        const S = TenantAdminSmoke
        try
        {
            await new KubectlCli(this.context).RolloutStatus(S.SystemNamespace, admin)
            this.Expect(S.Labels.Rollout, true)
            return true
        }
        catch (e)
        {
            this.Expect(S.Labels.Rollout, false, e instanceof Error ? e.message : String(e))
            return false
        }
    }

    /** Port-forwards `target` (`svc/<name>`) in pragmatic-system to a free local port; resolves with that port once it reports forwarding. */
    private async StartForward(target: string, remotePort: number): Promise<number>
    {
        const S = TenantAdminSmoke
        const local = await S.FreePort()
        const child = spawn(S.Kubectl, [S.ContextFlag, this.context, S.NamespaceFlag, S.SystemNamespace, S.PortForwardVerb, target, `${local}${S.PortSep}${remotePort}`])
        this.forwards.push(child)
        await new Promise<void>((resolve, reject) =>
        {
            const timer = setTimeout(() => reject(new Error(S.ForwardTimeoutMessage)), S.ForwardTimeoutMs)
            child.stdout?.on(S.DataEvent, (chunk: Buffer) =>
            {
                if (chunk.toString().includes(S.ForwardingReady))
                {
                    clearTimeout(timer)
                    resolve()
                }
            })
            child.on(S.ErrorEvent, err =>
            {
                clearTimeout(timer)
                reject(err)
            })
        })
        return local
    }

    private static FreePort(): Promise<number>
    {
        return new Promise<number>((resolve, reject) =>
        {
            const server = createServer()
            server.once(TenantAdminSmoke.ErrorEvent, reject)
            server.listen(0, TenantAdminSmoke.LoopbackHost, () =>
            {
                const port = (server.address() as { port: number }).port
                server.close(() => resolve(port))
            })
        })
    }

    private async CheckUnauthenticated(port: number, host: string): Promise<void>
    {
        const S = TenantAdminSmoke
        const root = await this.Http(port, host, S.RootPath)
        const contentType = String(root.headers[S.ContentTypeResponseHeader] ?? S.EmptyString)
        this.Expect(S.Labels.SpaServed, root.status === S.StatusOk && contentType.includes(S.HtmlWord), S.StatusWord + String(root.status) + S.Space + contentType)
        const session = await this.Http(port, host, S.SessionPath)
        this.Expect(S.Labels.SessionGate, session.status === S.StatusUnauthorized, S.StatusWord + String(session.status))
        const api = await this.Http(port, host, S.HivesPath)
        this.Expect(S.Labels.ApiGate, api.status === S.StatusUnauthorized, S.StatusWord + String(api.status))
    }

    /** Owner (real sign-in via the runtime) lists hives / manifests, adopts the version; the platform operator API records it. */
    private async CheckApiHalf(): Promise<void>
    {
        const S = TenantAdminSmoke
        const hiveId = process.env[S.HiveEnv]?.trim() ?? S.EmptyString
        const version = process.env[S.AdoptVersionEnv]?.trim() ?? S.EmptyString
        const required = [
            ConsoleTargetEnv.PlatformUrl, ConsoleTargetEnv.OperatorEmail, ConsoleTargetEnv.OperatorPasswordFile,
            ConsoleTargetEnv.TenantUrl, ConsoleTargetEnv.OwnerEmail, ConsoleTargetEnv.OwnerPasswordFile,
        ]
        const missing = [...this.target.Missing(required), ...(hiveId === S.EmptyString ? [S.HiveEnv] : []), ...(version === S.EmptyString ? [S.AdoptVersionEnv] : [])]
        if (missing.length > 0)
        {
            console.log(S.SkipTag + S.SkipApiHalf + missing.join(S.Comma))
            return
        }
        const owner = this.target.TenantRuntime(this.target.Value(ConsoleTargetEnv.TenantUrl), ConsoleTargetEnv.OwnerEmail, ConsoleTargetEnv.OwnerPasswordFile)
        try
        {
            const hives = await owner.Api.Call(S.MethodGet, S.HivesPath)
            this.Expect(S.Labels.Hives, hives.status === S.StatusOk, S.StatusWord + String(hives.status))
            const manifests = await owner.Api.Call(S.MethodGet, S.ManifestsPath)
            this.Expect(S.Labels.Manifests, manifests.status === S.StatusOk, S.StatusWord + String(manifests.status))
            const adopt = await owner.Api.Call(S.MethodPost, S.HivesPrefix + encodeURIComponent(hiveId) + S.TargetSuffix, { [S.VersionKey]: version })
            this.Expect(S.Labels.Adopt, adopt.status === S.StatusNoContent, S.StatusWord + String(adopt.status))
            const operator = await this.target.Operator()
            const rollout = await operator.Call(S.MethodGet, S.OperatorRolloutPrefix + encodeURIComponent(hiveId) + S.OperatorRolloutSuffix)
            this.Expect(S.Labels.Recorded, rollout.status === S.StatusOk && rollout.body?.[S.TargetVersionKey] === version, S.StatusWord + String(rollout.status))
        }
        finally
        {
            await owner.Runtime.Close()
        }
    }

    /** One request through the port-forward with the tenant Host header. */
    private Http(port: number, host: string, path: string): Promise<HttpResult>
    {
        const S = TenantAdminSmoke
        return new Promise<HttpResult>((resolve, reject) =>
        {
            const req = request({ host: S.LoopbackHost, port, path, method: S.MethodGet, headers: { [S.HostHeader]: host } }, res =>
            {
                const chunks: Buffer[] = []
                res.on(S.DataEvent, (c: Buffer) => chunks.push(c))
                res.on(S.EndEvent, () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString() }))
            })
            req.on(S.ErrorEvent, reject)
            req.end()
        })
    }

    /** Read-only: prints the pod list plus the init-container and server log tails (redacted) so a failed probe is diagnosable. */
    private async Diagnose(admin: string): Promise<void>
    {
        const S = TenantAdminSmoke
        const deploy = S.DeploymentPrefix + admin
        await this.BestEffort(deploy, async () =>
        {
            const pods = await this.exec.Run(S.Kubectl, [S.ContextFlag, this.context, S.GetVerb, S.PodKind, S.NamespaceFlag, S.SystemNamespace])
            console.log(S.InfoTag + S.InfoPods + KubectlError.Redact(pods.stdout))
        })
        for (const [container, header] of [[S.SeedContainer, S.InfoSeedLogs], [S.TenantAdminContainer, S.InfoAdminLogs]])
        {
            await this.BestEffort(container, async () =>
            {
                const logs = await this.exec.Run(S.Kubectl, [S.ContextFlag, this.context, S.LogsVerb, deploy, S.ContainerFlag, container, S.NamespaceFlag, S.SystemNamespace, S.TailFlag])
                console.log(S.InfoTag + header + KubectlError.Redact(logs.stdout + logs.stderr))
            })
        }
    }

    private async BestEffort(what: string, action: () => Promise<unknown>): Promise<void>
    {
        const S = TenantAdminSmoke
        try
        {
            await action()
        }
        catch (e)
        {
            console.log(S.TeardownWarning + what + S.DetailSep + KubectlError.Redact(e instanceof Error ? e.message : String(e)))
        }
    }

    private Expect(label: string, ok: boolean, detail: string = TenantAdminSmoke.EmptyString): void
    {
        if (!ok)
        {
            this.failed = true
        }
        const suffix = ok || detail === TenantAdminSmoke.EmptyString ? TenantAdminSmoke.EmptyString : TenantAdminSmoke.DetailSep + KubectlError.Redact(detail)
        console.log((ok ? TenantAdminSmoke.PassTag : TenantAdminSmoke.FailTag) + label + suffix)
    }

    /** True when this module is the process entry point (not when imported). */
    public static IsEntryPoint(): boolean
    {
        return process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]
    }
}

if (TenantAdminSmoke.IsEntryPoint())
{
    await TenantAdminSmoke.Main()
}
