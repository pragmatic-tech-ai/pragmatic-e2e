/**
 * GATED real-cluster PROBE smoke for an in-cluster environment (created through the console). NOT part of `tsx --test`.
 *
 * Probe-only (migrate-and-retire ruling): it no longer composes EnvironmentService / K8sManifestBuilder /
 * EnvironmentWorkloadFactory / the hive orchestrator in-process (that was the subject under test and belongs to
 * pragmatic-platform-admin; see retired-to-console-repo.md). It probes an ALREADY-PROVISIONED environment on the smoke
 * cluster (see SmokeCluster), selected by E2E_ENV_NAME (a Template.DemoContoso environment bound to an in-cluster hive):
 *
 *   npx tsx src/smoke/in-cluster-env-create-smoke.ts
 *
 * kubectl probes (always): the env namespace exists; the seed marker `.env-seeded` is present under data/<id>; a live-data
 * probe written into the data dir survives `kubectl rollout restart` (a restart does not re-seed); an out-of-band
 * `kubectl scale` to 0 and back to 1 drives the Deployment's ready replicas to 0 and back.
 *
 * Platform-admin API half (only when the E2E_CONSOLES_* variables of console-target.ts are set; routes are the ones
 * src/e2e/consoles/tests/environment-service.test.ts is grounded on): the operator list `GET /api/environments` carries
 * Service-DNS endpoints (not localhost) for the environment, and its listed status flips Stopped/Running after the
 * owner's `POST /tenant-api/environments/<name>/stop|start` and after an out-of-band scale; after Stop the namespace, data PVC
 * and env Secrets are retained (kubectl) and after Start the live-data probe is still on the PVC and /healthz answers.
 *
 * Named skips (no e2e bring-up / credential-inspection endpoint): env Create/Delete/Recreate bring-up (covered by the
 * environment-service black-box test for the API half), northwind registration and Cypher read over the env admin
 * (needs the env admin credential, which only the in-process control-plane bundle held).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { KubectlError, NodeExecFile } from '@pragmatic-tech-ai/pragmatic-kube'
import { ConsoleTarget, ConsoleTargetEnv } from '../e2e/consoles/console-target.js'
import type { OperatorApiClient } from '../runtime/server/operator-api-client.js'
import type { ILoopApi } from '../runtime/server/loop-api.js'
import type { ServerRuntime } from '../runtime/server/server-runtime.js'
import { EnvStatus } from '../runtime/wire/wire-types.js'
import { SmokeCluster } from './smoke-cluster.js'

/** The platform-admin / tenant API reads and actions the smoke drives; null-object-free: absent when the backend is not configured. */
class EnvApi
{
    private static readonly ListPath = '/api/environments'
    private static readonly TenantEnvsPath = '/tenant-api/environments/'
    private static readonly PathSeparator = '/'
    private static readonly MethodGet = 'GET'
    private static readonly MethodPost = 'POST'
    private static readonly StatusOk = 200
    private static readonly NameKey = 'name'
    private static readonly StatusKey = 'status'
    private static readonly HttpUrlKey = 'httpUrl'
    private static readonly WsUrlKey = 'wsUrl'
    private static readonly ListFailed = 'platform admin environment list did not answer 200: status '

    private constructor(private readonly runtime: ServerRuntime, private readonly owner: ILoopApi, private readonly operator: OperatorApiClient)
    {
    }

    /** The configured API, or undefined when any E2E_CONSOLES_* variable it needs is unset. */
    public static async OpenIfConfigured(target: ConsoleTarget, vars: readonly string[]): Promise<EnvApi | undefined>
    {
        if (target.SkipUnless(vars) !== false)
        {
            return undefined
        }
        const owner = target.TenantRuntime(target.Value(ConsoleTargetEnv.TenantUrl), ConsoleTargetEnv.OwnerEmail, ConsoleTargetEnv.OwnerPasswordFile)
        return new EnvApi(owner.Runtime, owner.Api, await target.OperatorJson())
    }

    /** The platform admin's reconciled list record for `name`, or undefined when not listed. */
    public async Listed(name: string): Promise<Record<string, unknown> | undefined>
    {
        const answer = await this.operator.CallJson(EnvApi.MethodGet, EnvApi.ListPath)
        if (answer.status !== EnvApi.StatusOk || !Array.isArray(answer.json))
        {
            throw new Error(EnvApi.ListFailed + String(answer.status))
        }
        return (answer.json as Record<string, unknown>[]).find(e => e[EnvApi.NameKey] === name)
    }

    public async ListedStatus(name: string): Promise<unknown>
    {
        return (await this.Listed(name))?.[EnvApi.StatusKey]
    }

    public static EndpointsOf(record: Record<string, unknown> | undefined): string[]
    {
        return [record?.[EnvApi.HttpUrlKey], record?.[EnvApi.WsUrlKey]].map(u => (typeof u === 'string' ? u : ''))
    }

    /** `POST /tenant-api/environments/<name>/<action>` as the tenant owner; the HTTP status. */
    public async Action(name: string, action: string): Promise<number>
    {
        return (await this.owner.Call(EnvApi.MethodPost, EnvApi.TenantEnvsPath + encodeURIComponent(name) + EnvApi.PathSeparator + action)).status
    }

    public async Close(): Promise<void>
    {
        await this.runtime.Close()
    }
}

export class InClusterEnvCreateSmoke
{
    private static readonly Context = SmokeCluster.Context()
    private static readonly EnvNameEnv = 'E2E_ENV_NAME'
    private static readonly DemoIdEnv = 'E2E_ENV_DEMO_ID'
    private static readonly DefaultDemoId = 'contoso'
    /** Mirrors the env workload naming: namespace `pragmatic-env-<name>`, server Deployment `<namespace>-server`, container `server`. */
    private static readonly NamespacePrefix = 'pragmatic-env-'
    private static readonly DeploymentSuffix = '-server'
    private static readonly ServerContainer = 'server'
    private static readonly ApiVars: readonly string[] = [
        ConsoleTargetEnv.PlatformUrl, ConsoleTargetEnv.OperatorEmail, ConsoleTargetEnv.OperatorPasswordFile, ConsoleTargetEnv.TenantId,
        ConsoleTargetEnv.TenantUrl, ConsoleTargetEnv.OwnerEmail, ConsoleTargetEnv.OwnerPasswordFile,
    ]
    private static readonly ActionStop = 'stop'
    private static readonly ActionStart = 'start'
    private static readonly StatusOk = 200
    private static readonly Kubectl = 'kubectl'
    private static readonly ContextFlag = '--context'
    private static readonly GetVerb = 'get'
    private static readonly NamespaceKind = 'namespace'
    private static readonly NotFoundWord = 'NotFound'
    private static readonly ClusterDnsSuffix = '.svc.cluster.local'
    private static readonly LocalhostMarker = 'localhost'
    private static readonly EmptyString = ''
    private static readonly PassTag = 'PASS '
    private static readonly FailTag = 'FAIL '
    private static readonly InfoTag = 'INFO '
    private static readonly SkipTag = 'SKIP '
    private static readonly DetailSep = ' -- '
    private static readonly Space = ' '
    private static readonly TeardownWarning = 'WARN best-effort restore failed for '
    private static readonly OverallPass = 'OVERALL PASS'
    private static readonly OverallFail = 'OVERALL FAIL'
    private static readonly CrashPrefix = 'smoke crashed: '
    private static readonly EnvNameMissing = 'set E2E_ENV_NAME to the name of a provisioned in-cluster (Template.DemoContoso) environment'
    private static readonly EndpointPrefix = 'endpoint='
    private static readonly ExecVerb = 'exec'
    private static readonly RolloutVerb = 'rollout'
    private static readonly RestartVerb = 'restart'
    private static readonly StatusVerb = 'status'
    private static readonly ScaleVerb = 'scale'
    private static readonly ReplicasFlag = '--replicas='
    private static readonly PortForwardVerb = 'port-forward'
    private static readonly NamespaceFlag = '-n'
    private static readonly PvcKind = 'pvc'
    private static readonly SecretKind = 'secret'
    private static readonly NameOutput = '-o=name'
    private static readonly ReadyReplicasPath = '-o=jsonpath={.status.readyReplicas}'
    private static readonly DeploymentKind = 'deployment'
    private static readonly ZeroReplicas = 0
    private static readonly OneReplica = 1
    private static readonly ReplicaAttempts = 60
    private static readonly ReplicaIntervalMs = 2000
    private static readonly ListedWaitMs = 30000
    private static readonly ListedPollMs = 1000
    private static readonly HealthzPath = '/healthz'
    private static readonly ContainerFlag = '-c'
    private static readonly ArgSeparator = '--'
    private static readonly DeploymentPrefix = 'deployment/'
    private static readonly ShellBinary = 'sh'
    private static readonly ShellEvalFlag = '-c'
    private static readonly TestFileCommand = 'test -f '
    private static readonly WriteProbeCommand = 'echo '
    private static readonly RedirectOperator = ' > '
    private static readonly DataMount = '/pragmatic/data'
    private static readonly SeedMarkerName = '.env-seeded'
    private static readonly LiveProbeName = 'live-probe.txt'
    private static readonly LiveProbeValue = 'live-data-must-survive-restart'
    private static readonly PathSeparator = '/'
    private static readonly LocalPortBase = 18000
    private static readonly LocalPortSpread = 1000
    private static readonly ServerPort = 8080
    private static readonly PortMapSeparator = ':'
    private static readonly ForwardingBanner = 'Forwarding from'
    private static readonly DataEvent = 'data'
    private static readonly ErrorEvent = 'error'
    private static readonly Utf8Encoding = 'utf8'
    private static readonly SigTerm = 'SIGTERM'
    private static readonly ForwardTimeoutMs = 30000
    private static readonly ForwardTimeoutMessage = 'port-forward did not become ready in time'
    private static readonly LoopbackHttp = 'http://127.0.0.1:'
    private static readonly Labels = {
        Namespace: 'env: namespace exists in the cluster',
        Endpoint: 'endpoint: platform-admin list carries Service DNS endpoints, not localhost',
        Marker: 'env: seed marker .env-seeded present under data/<id> (init-container projected the tree)',
        LiveWrite: 'env: live-data probe written into the data dir',
        NoReseedMarker: 'restart: after rollout restart the .env-seeded marker is intact (no re-seed)',
        NoReseedLive: 'restart: after rollout restart the live-data probe survived (seed did not clobber live state)',
        StopRefused: 'stop: owner Stop answers 200',
        StopScaled: 'stop: server Deployment scaled to 0 ready replicas (pod gone)',
        StopListed: 'stop: platform-admin list reports the environment Stopped',
        StopRetained: 'stop: namespace, data PVC and env Secrets still exist (nothing torn down)',
        StartRefused: 'start: owner Start answers 200',
        StartBack: 'start: server Deployment back to 1 ready replica',
        StartListed: 'start: platform-admin list reports the environment Running',
        StartHealthy: 'start: /healthz answers OK through the tunnel',
        StartDataKept: 'start: live-data probe written before Stop survived (PVC data preserved)',
        ScaleStopped: 'out-of-band: scale to 0 drives ready replicas to 0',
        ScaleListedStopped: 'out-of-band: scale to 0 (no Stop call) is reported Stopped in the platform-admin list',
        ScalePodBack: 'out-of-band: scale back to 1 drives ready replicas to 1',
        ScaleListedRunning: 'out-of-band: scale back to 1 is reported Running in the platform-admin list',
    }
    private static readonly Skips = [
        'create/delete/recreate: namespace appears, is torn down and a same-name Create does not collide -- needs an e2e backend in-cluster env bring-up API with hive binding (in-process EnvironmentService retired to pragmatic-platform-admin; API Create/Delete/409 covered by environment-service.test.ts)',
        'demo: northwind is registered and its graph is queryable over the env admin -- needs an env-admin credential inspection endpoint (the credential only lived in the in-process control-plane bundle)',
    ]
    private static readonly SkipNoApi = ' -- E2E_CONSOLES_* backend variables not set (console-target.ts)'
    private static readonly SkipLabels = {
        Endpoint: 'endpoint: platform-admin list endpoint check',
        StopStart: 'stop/start: owner Stop/Start via the tenant API with retained-resource and healthz probes',
        ListedFlips: 'out-of-band: listed status flips',
    }

    private failed = false
    private forward: ChildProcess | undefined
    private api: EnvApi | undefined

    public static async Main(): Promise<void>
    {
        const ok = await new InClusterEnvCreateSmoke().Run()
        console.log(ok ? InClusterEnvCreateSmoke.OverallPass : InClusterEnvCreateSmoke.OverallFail)
        process.exit(ok ? 0 : 1)
    }

    public async Run(): Promise<boolean>
    {
        const S = InClusterEnvCreateSmoke
        const name = process.env[S.EnvNameEnv]
        if (name === undefined || name === S.EmptyString)
        {
            console.log(S.CrashPrefix + S.EnvNameMissing)
            return false
        }
        const namespace = S.NamespacePrefix + name
        const deployment = namespace + S.DeploymentSuffix
        const dataDir = S.DataMount + S.PathSeparator + (process.env[S.DemoIdEnv] ?? S.DefaultDemoId)
        const markerPath = dataDir + S.PathSeparator + S.SeedMarkerName
        const probePath = dataDir + S.PathSeparator + S.LiveProbeName
        let scaledDown = false
        try
        {
            this.api = await EnvApi.OpenIfConfigured(new ConsoleTarget(), S.ApiVars)
            this.Expect(S.Labels.Namespace, (await this.GetNamespace(namespace)) !== undefined)
            await this.CheckEndpoint(name)

            this.Expect(S.Labels.Marker, await this.PodHasFile(namespace, deployment, markerPath))
            await this.PodExec(namespace, deployment, S.WriteProbeCommand + S.LiveProbeValue + S.RedirectOperator + probePath)
            this.Expect(S.Labels.LiveWrite, await this.PodHasFile(namespace, deployment, probePath))
            await this.KubectlOut([S.RolloutVerb, S.RestartVerb, S.DeploymentPrefix + deployment, S.NamespaceFlag, namespace])
            await this.KubectlOut([S.RolloutVerb, S.StatusVerb, S.DeploymentPrefix + deployment, S.NamespaceFlag, namespace])
            // A failed restart/rollout throws above; the marker and probe checks below are the real post-restart assertions.
            this.Expect(S.Labels.NoReseedMarker, await this.PodHasFile(namespace, deployment, markerPath))
            this.Expect(S.Labels.NoReseedLive, await this.PodHasFile(namespace, deployment, probePath))

            await this.CheckStopStart(name, namespace, deployment, probePath)
            scaledDown = true
            await this.CheckOutOfBandScale(name, namespace, deployment)
            scaledDown = false
            for (const skip of S.Skips)
            {
                console.log(S.SkipTag + skip)
            }
        }
        catch (err)
        {
            this.failed = true
            console.log(S.CrashPrefix + KubectlError.Redact(err instanceof Error ? err.message : String(err)))
        }
        finally
        {
            if (scaledDown)
            {
                await this.BestEffortRestore(namespace, deployment)
            }
            this.StopForward()
            await this.api?.Close()
        }
        return !this.failed
    }

    /** The platform-admin list carries cluster Service DNS endpoints for the environment (migrated from EnvironmentDtoMapper.ToDto). */
    private async CheckEndpoint(name: string): Promise<void>
    {
        const S = InClusterEnvCreateSmoke
        if (this.api === undefined)
        {
            console.log(S.SkipTag + S.SkipLabels.Endpoint + S.SkipNoApi)
            return
        }
        const [http, ws] = EnvApi.EndpointsOf(await this.api.Listed(name))
        console.log(S.InfoTag + S.EndpointPrefix + String(http) + S.Space + String(ws))
        this.Expect(S.Labels.Endpoint, [http, ws].every(u => u.includes(S.ClusterDnsSuffix) && !u.includes(S.LocalhostMarker)))
    }

    /**
     * Stop = scale-to-zero: the pod disappears but the namespace, data PVC and env Secrets are retained; Start brings the pod
     * back healthy with the pre-Stop live-data probe still on the PVC. Driven through the owner's tenant API; kubectl probes.
     */
    private async CheckStopStart(name: string, namespace: string, deployment: string, probePath: string): Promise<void>
    {
        const S = InClusterEnvCreateSmoke
        if (this.api === undefined)
        {
            console.log(S.SkipTag + S.SkipLabels.StopStart + S.SkipNoApi)
            return
        }
        this.Expect(S.Labels.StopRefused, (await this.api.Action(name, S.ActionStop)) === S.StatusOk)
        this.Expect(S.Labels.StopScaled, await this.WaitReadyReplicas(namespace, deployment, S.ZeroReplicas))
        this.Expect(S.Labels.StopListed, await this.WaitListedStatus(name, EnvStatus.Stopped))
        const pvcs = await this.KubectlOut([S.GetVerb, S.PvcKind, S.NameOutput, S.NamespaceFlag, namespace])
        const secrets = await this.KubectlOut([S.GetVerb, S.SecretKind, S.NameOutput, S.NamespaceFlag, namespace])
        this.Expect(S.Labels.StopRetained, (await this.GetNamespace(namespace)) !== undefined && pvcs.trim().length > 0 && secrets.trim().length > 0)

        this.Expect(S.Labels.StartRefused, (await this.api.Action(name, S.ActionStart)) === S.StatusOk)
        this.Expect(S.Labels.StartBack, await this.WaitReadyReplicas(namespace, deployment, S.OneReplica))
        this.Expect(S.Labels.StartListed, await this.WaitListedStatus(name, EnvStatus.Running))
        const port = await this.StartForward(namespace, deployment)
        const health = await fetch(S.LoopbackHttp + String(port) + S.HealthzPath)
        this.StopForward()
        this.Expect(S.Labels.StartHealthy, health.ok)
        this.Expect(S.Labels.StartDataKept, await this.PodHasFile(namespace, deployment, probePath))
    }

    /** An out-of-band `kubectl scale` (NO Stop/Start call) drives replicas; with the API configured the listed status must flip with it. */
    private async CheckOutOfBandScale(name: string, namespace: string, deployment: string): Promise<void>
    {
        const S = InClusterEnvCreateSmoke
        await this.Scale(namespace, deployment, S.ZeroReplicas)
        this.Expect(S.Labels.ScaleStopped, await this.WaitReadyReplicas(namespace, deployment, S.ZeroReplicas))
        await this.ExpectListedFlip(S.Labels.ScaleListedStopped, name, EnvStatus.Stopped)
        await this.Scale(namespace, deployment, S.OneReplica)
        this.Expect(S.Labels.ScalePodBack, await this.WaitReadyReplicas(namespace, deployment, S.OneReplica))
        await this.ExpectListedFlip(S.Labels.ScaleListedRunning, name, EnvStatus.Running)
    }

    private async ExpectListedFlip(label: string, name: string, wanted: EnvStatus): Promise<void>
    {
        const S = InClusterEnvCreateSmoke
        if (this.api === undefined)
        {
            console.log(S.SkipTag + label + S.SkipNoApi)
            return
        }
        this.Expect(label, await this.WaitListedStatus(name, wanted))
    }

    private async Scale(namespace: string, deployment: string, replicas: number): Promise<void>
    {
        const S = InClusterEnvCreateSmoke
        await this.KubectlOut([S.ScaleVerb, S.DeploymentPrefix + deployment, S.ReplicasFlag + String(replicas), S.NamespaceFlag, namespace])
    }

    /** Polls the platform-admin list until the named environment reports the wanted status, or the wait budget elapses. */
    private async WaitListedStatus(name: string, wanted: EnvStatus): Promise<boolean>
    {
        const S = InClusterEnvCreateSmoke
        const deadline = Date.now() + S.ListedWaitMs
        while (Date.now() < deadline)
        {
            if ((await (this.api as EnvApi).ListedStatus(name)) === wanted)
            {
                return true
            }
            await new Promise<void>(resolve => setTimeout(resolve, S.ListedPollMs))
        }
        return false
    }

    /** Polls the Deployment's readyReplicas (empty output means 0) until it equals the wanted count. */
    private async WaitReadyReplicas(namespace: string, deployment: string, wanted: number): Promise<boolean>
    {
        const S = InClusterEnvCreateSmoke
        for (let attempt = 0; attempt < S.ReplicaAttempts; attempt++)
        {
            const out = await this.KubectlOut([S.GetVerb, S.DeploymentKind, deployment, S.ReadyReplicasPath, S.NamespaceFlag, namespace])
            if (Number(out.trim() || S.ZeroReplicas) === wanted)
            {
                return true
            }
            await new Promise<void>(resolve => setTimeout(resolve, S.ReplicaIntervalMs))
        }
        return false
    }

    private async KubectlOut(args: string[]): Promise<string>
    {
        const S = InClusterEnvCreateSmoke
        const out = await new NodeExecFile().Run(S.Kubectl, [S.ContextFlag, S.Context, ...args])
        return out.stdout
    }

    /** Spawns `kubectl port-forward deployment/<d> <local>:8080` and resolves the local port once kubectl reports it is forwarding. */
    private StartForward(namespace: string, deployment: string): Promise<number>
    {
        const S = InClusterEnvCreateSmoke
        const local = S.LocalPortBase + Math.floor(Math.random() * S.LocalPortSpread)
        const child = spawn(S.Kubectl, [S.ContextFlag, S.Context, S.PortForwardVerb, S.DeploymentPrefix + deployment, String(local) + S.PortMapSeparator + String(S.ServerPort), S.NamespaceFlag, namespace])
        this.forward = child
        return new Promise<number>((resolve, reject) =>
        {
            const timer = setTimeout(() =>
            {
                child.kill(S.SigTerm)
                reject(new Error(S.ForwardTimeoutMessage))
            }, S.ForwardTimeoutMs)
            child.stdout?.setEncoding(S.Utf8Encoding)
            child.stdout?.on(S.DataEvent, (chunk: string) =>
            {
                if (chunk.includes(S.ForwardingBanner))
                {
                    clearTimeout(timer)
                    resolve(local)
                }
            })
            child.on(S.ErrorEvent, (e: Error) =>
            {
                clearTimeout(timer)
                reject(e)
            })
        })
    }

    private StopForward(): void
    {
        this.forward?.kill(InClusterEnvCreateSmoke.SigTerm)
        this.forward = undefined
    }

    private async PodExec(namespace: string, deployment: string, script: string): Promise<string>
    {
        const S = InClusterEnvCreateSmoke
        return await this.KubectlOut([S.ExecVerb, S.DeploymentPrefix + deployment, S.NamespaceFlag, namespace, S.ContainerFlag, S.ServerContainer, S.ArgSeparator, S.ShellBinary, S.ShellEvalFlag, script])
    }

    private async PodHasFile(namespace: string, deployment: string, path: string): Promise<boolean>
    {
        try
        {
            await this.PodExec(namespace, deployment, InClusterEnvCreateSmoke.TestFileCommand + path)
            return true
        }
        catch
        {
            return false
        }
    }

    /** `kubectl get namespace` output when it exists; undefined on NotFound; any other failure is a real error. */
    private async GetNamespace(namespace: string): Promise<string | undefined>
    {
        const S = InClusterEnvCreateSmoke
        try
        {
            return await this.KubectlOut([S.GetVerb, S.NamespaceKind, namespace])
        }
        catch (e)
        {
            const stderr = String((e as { stderr?: unknown }).stderr ?? S.EmptyString)
            if (stderr.includes(S.NotFoundWord))
            {
                return undefined
            }
            throw e
        }
    }

    /** Last-resort scale back to 1 so a failed run never leaves the probed environment stopped. */
    private async BestEffortRestore(namespace: string, deployment: string): Promise<void>
    {
        const S = InClusterEnvCreateSmoke
        try
        {
            await this.Scale(namespace, deployment, S.OneReplica)
        }
        catch (e)
        {
            console.log(S.TeardownWarning + deployment + S.DetailSep + KubectlError.Redact(e instanceof Error ? e.message : String(e)))
        }
    }

    private Expect(label: string, ok: boolean, detail: string = InClusterEnvCreateSmoke.EmptyString): void
    {
        const S = InClusterEnvCreateSmoke
        if (!ok)
        {
            this.failed = true
        }
        const suffix = ok || detail === S.EmptyString ? S.EmptyString : S.DetailSep + detail
        console.log((ok ? S.PassTag : S.FailTag) + label + suffix)
    }

    /** True when this module is the process entry point (not when imported). */
    public static IsEntryPoint(): boolean
    {
        return process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]
    }
}

if (InClusterEnvCreateSmoke.IsEntryPoint())
{
    await InClusterEnvCreateSmoke.Main()
}
