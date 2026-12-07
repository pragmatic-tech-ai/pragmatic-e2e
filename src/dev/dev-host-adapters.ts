/**
 * The real ends of the DevHost seams (dev-host.ts): the operator's host routes, the kind CLI, the detached-process runtime
 * and the customer's path to the local console. Nothing here is unit-tested against a live system; the local customer-API client's request shapes are
 * (tests/dev-host-adapters.test.ts), and DevHost itself runs against fakes.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { NodeExecFile, type IExecFile } from '@pragmatic-tech-ai/pragmatic-kube'
import { DevCa } from '@pragmatic-tech-ai/pragmatic-identity-source-oidc'
import { OperatorApiClient } from '../live-loop/operator-api-client.js'
import { ProcessTree } from '../live-loop/process-tree.js'
import { CustomerApiLink } from '@pragmatic-tech-ai/pragmatic-customer-api-contract'
import { CustomerCallAuthenticator } from '@pragmatic-tech-ai/pragmatic-entitlements-contract'
import { HostedCluster, HostedClusters, type ConsoleReach } from '../journey/live/hosted-cluster.js'
import { NodeProcessRunner } from '../journey/live/process-runner.js'
import { WaitObservation, Waiter } from '../journey/waiter.js'
import { LocalCentralLogin } from './local-central-login.js'
import { StaffHiveGuard } from './staff-hive-guard.js'
import {
    DevHostNames, DevHostReadyKind,
    type DevHostOptions, type DevHostSeams, type DevHostServiceSpec, type HiveView, type ICentralLoginTokens, type HostReport, type IDevHostRuntime, type IHostAgentClient, type IKindRunner, type IPlacementClient, type IReleaseCatalogue, type IRunningService, type TlsMaterial,
} from './dev-host.js'

/** The operator API the host routes need (OperatorApiClient is one). */
export interface IHostRouteApi
{
    Login(email: string, password: string): Promise<void>
    Call(method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> | undefined }>
    CallJson(method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }>
}

/** The operator's host routes: `POST /api/hosts/enrolment-code` and `GET /api/hosts`, signed in with the operator's password file. */
export class OperatorHostAgentClient implements IHostAgentClient
{
    private static readonly MethodPost = 'POST'
    private static readonly MethodGet = 'GET'
    private static readonly EnrolmentCodePath = '/api/hosts/enrolment-code'
    private static readonly HostsPath = '/api/hosts'
    private static readonly StatusOk = 200
    private static readonly StatusCreated = 201
    private static readonly CodeKey = 'code'
    private static readonly IssueFailedPrefix = 'issuing a host enrolment code failed: status '
    private static readonly ListFailedPrefix = 'listing the hosts failed: status '
    private static readonly NoCode = 'the operator answered no host code'
    private static readonly Utf8 = 'utf8'

    private signedIn = false

    public constructor(private readonly api: IHostRouteApi, private readonly email: string, private readonly passwordFile: string)
    {
    }

    public async IssueEnrolmentCode(): Promise<string>
    {
        const C = OperatorHostAgentClient
        await this.SignIn()
        const answer = await this.api.Call(C.MethodPost, C.EnrolmentCodePath)
        if (answer.status !== C.StatusCreated)
        {
            throw new Error(C.IssueFailedPrefix + String(answer.status))
        }
        const code = answer.body?.[C.CodeKey]
        if (typeof code !== 'string' || code.length === 0)
        {
            throw new Error(C.NoCode)
        }
        return code
    }

    public async ListHosts(): Promise<readonly HostReport[]>
    {
        const C = OperatorHostAgentClient
        await this.SignIn()
        const answer = await this.api.CallJson(C.MethodGet, C.HostsPath)
        if (answer.status !== C.StatusOk || !Array.isArray(answer.json))
        {
            throw new Error(C.ListFailedPrefix + String(answer.status))
        }
        return (answer.json as ReadonlyArray<Record<string, unknown>>).map(row => ({
            Id: String(row.id),
            Machine: String(row.machine),
            LastReportAt: typeof row.lastReportAt === 'string' ? row.lastReportAt : null,
            FreeSlots: typeof row.freeSlots === 'number' ? row.freeSlots : 0,
            Health: typeof row.health === 'string' ? row.health : null,
        }))
    }

    private async SignIn(): Promise<void>
    {
        const C = OperatorHostAgentClient
        if (!this.signedIn)
        {
            await this.api.Login(this.email, readFileSync(this.passwordFile, C.Utf8).trim())
            this.signedIn = true
        }
    }
}

/** The console answered the refresh with a status (a real refusal, e.g. 409 no credential): final, never retried. */
export class RefreshRefusedError extends Error
{
    private static readonly ErrorName = 'RefreshRefusedError'

    public constructor(message: string)
    {
        super(message)
        this.name = RefreshRefusedError.ErrorName
    }
}

/**
 * The operator's release catalogue: `POST /api/releases/refresh`, signed in with the operator's password file. A Hosted
 * placement installs a verified release and the scheduler holds a request until one is offered, so the dev host refreshes
 * the catalogue before it places; a refused refresh (no credential configured) fails loudly instead of a silent timeout.
 */
export class OperatorReleaseCatalogue implements IReleaseCatalogue
{
    private static readonly MethodPost = 'POST'
    private static readonly RefreshPath = '/api/releases/refresh'
    private static readonly StatusOk = 200
    private static readonly StatusConflict = 409
    private static readonly RefusedPrefix = 'the dev host could not refresh its release catalogue (a Hosted placement needs a verified release); POST /api/releases/refresh answered status '
    private static readonly NotConfiguredHint = ' (409 means the console has no release catalogue configured — set PRAGMATIC_RELEASE_CREDENTIAL_FILE to a GHCR read credential)'
    private static readonly Utf8 = 'utf8'
    // The refresh pulls and verifies every offered release's chart from GHCR; a flaky registry can drop the connection
    // mid-pull (a bare "fetch failed", no status). That is transient and the refresh is idempotent, so retry it; a refusal
    // the console answered with a status is final and is not retried.
    private static readonly Attempts = 6
    private static readonly RetryDelayMs = 5_000
    private static readonly ExhaustedPrefix = 'the dev host could not refresh its release catalogue after retrying (GHCR kept dropping the connection); last error: '

    private signedIn = false

    public constructor(private readonly api: IHostRouteApi, private readonly email: string, private readonly passwordFile: string, private readonly sleep: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)))
    {
    }

    public async Refresh(): Promise<void>
    {
        const C = OperatorReleaseCatalogue
        await this.SignIn()
        let lastError: unknown
        for (let attempt = 0; attempt < C.Attempts; attempt++)
        {
            if (attempt > 0)
            {
                await this.sleep(C.RetryDelayMs)
            }
            try
            {
                const answer = await this.api.Call(C.MethodPost, C.RefreshPath)
                if (answer.status !== C.StatusOk)
                {
                    throw new RefreshRefusedError(C.RefusedPrefix + String(answer.status) + (answer.status === C.StatusConflict ? C.NotConfiguredHint : ''))
                }
                return
            }
            catch (error)
            {
                // A refusal the console answered is final; only a dropped connection (GHCR flakiness) is worth retrying.
                if (error instanceof RefreshRefusedError)
                {
                    throw error
                }
                lastError = error
            }
        }
        throw new Error(C.ExhaustedPrefix + (lastError instanceof Error ? lastError.message : String(lastError)))
    }

    private async SignIn(): Promise<void>
    {
        const C = OperatorReleaseCatalogue
        if (!this.signedIn)
        {
            await this.api.Login(this.email, readFileSync(this.passwordFile, C.Utf8).trim())
            this.signedIn = true
        }
    }
}

/** The kind CLI: the cluster names and `delete cluster --name` (never the staff hive's cluster without the override: StaffHiveGuard). */
export class KindCliRunner implements IKindRunner
{
    private static readonly Kind = 'kind'
    private static readonly Docker = 'docker'
    private static readonly Kubectl = 'kubectl'
    private static readonly GetArgs: readonly string[] = ['get', 'clusters']
    private static readonly DeleteArgs: readonly string[] = ['delete', 'cluster', '--name']
    private static readonly ExportKubeconfigArgs: readonly string[] = ['export', 'kubeconfig', '--name']
    private static readonly KindNetwork = 'kind'
    private static readonly GatewayFormat: readonly string[] = ['network', 'inspect', KindCliRunner.KindNetwork, '--format', '{{range .IPAM.Config}}{{println .Gateway}}{{end}}']
    private static readonly ContextPrefix = 'kind-'
    private static readonly KubeSystem = 'kube-system'
    private static readonly CorefileKey = 'Corefile'
    private static readonly CorednsConfigMap = 'coredns'
    private static readonly CorednsDeployment = 'deployment/coredns'
    private static readonly ServerBlockOpen = '.:53 {'
    private static readonly Ipv4 = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/
    private static readonly NewLine = /\r?\n/
    private static readonly Eol = '\n'
    private static readonly NoKindGateway = 'the kind docker network has no IPv4 gateway'

    public constructor(private readonly exec: IExecFile = new NodeExecFile(), private readonly guard: StaffHiveGuard = new StaffHiveGuard())
    {
    }

    public async ListClusters(): Promise<readonly string[]>
    {
        const K = KindCliRunner
        const answer = await this.exec.Run(K.Kind, K.GetArgs)
        return answer.stdout.split(K.NewLine).map(line => line.trim()).filter(line => line.length > 0)
    }

    public async DeleteCluster(name: string): Promise<void>
    {
        const K = KindCliRunner
        this.guard.RequireMayDelete(name)
        await this.exec.Run(K.Kind, [...K.DeleteArgs, name])
    }

    public async MapHostToGateway(cluster: string, hostname: string): Promise<void>
    {
        const K = KindCliRunner
        const gateway = await this.KindGateway()
        const context = K.ContextPrefix + cluster
        await this.exec.Run(K.Kind, [...K.ExportKubeconfigArgs, cluster])
        const corefile = (await this.exec.Run(K.Kubectl, ['--context', context, '-n', K.KubeSystem, 'get', 'configmap', K.CorednsConfigMap, '-o', 'jsonpath={.data.' + K.CorefileKey + '}'])).stdout
        if (corefile.includes(hostname))
        {
            return
        }
        const patched = K.WithHostsBlock(corefile, gateway, hostname)
        const body = JSON.stringify({ data: { [K.CorefileKey]: patched } })
        await this.exec.Run(K.Kubectl, ['--context', context, '-n', K.KubeSystem, 'patch', 'configmap', K.CorednsConfigMap, '--type', 'merge', '-p', body])
        await this.exec.Run(K.Kubectl, ['--context', context, '-n', K.KubeSystem, 'rollout', 'restart', K.CorednsDeployment])
    }

    /** The kind docker network's IPv4 gateway (the dev host's address a placement cluster's pods route to). */
    private async KindGateway(): Promise<string>
    {
        const K = KindCliRunner
        const lines = (await this.exec.Run(K.Docker, [...K.GatewayFormat])).stdout.split(K.NewLine).map(line => line.trim())
        const gateway = lines.find(line => K.Ipv4.test(line))
        if (gateway === undefined)
        {
            throw new Error(K.NoKindGateway)
        }
        return gateway
    }

    /** Pure: the Corefile with a CoreDNS `hosts` block (gateway → hostname, fallthrough) inserted at the top of the `.:53` server block. */
    public static WithHostsBlock(corefile: string, gateway: string, hostname: string): string
    {
        const K = KindCliRunner
        const block = K.Eol + '    hosts {' + K.Eol + '        ' + gateway + ' ' + hostname + K.Eol + '        fallthrough' + K.Eol + '    }'
        return corefile.replace(K.ServerBlockOpen, K.ServerBlockOpen + block)
    }
}

/** Starts services as detached `tsx` processes with a log and a pid file in the stack folder, and waits for their readiness. */
export class NodeDevHostRuntime implements IDevHostRuntime
{
    private static readonly DeadlineMs = 180_000
    private static readonly PollMs = 2_000
    private static readonly LogSuffix = '.log'
    private static readonly PidSuffix = '.pid'
    private static readonly AppendFlag = 'a'
    private static readonly OwnerOnlyMode = 0o600
    private static readonly Utf8 = 'utf8'
    private static readonly Loopback = '127.0.0.1'
    private static readonly ConnectEvent = 'connect'
    private static readonly ErrorEvent = 'error'
    private static readonly ExitedPrefix = 'the service exited during start; see its log in the stack folder: '
    private static readonly NotReadyPrefix = 'the service was not ready in time; see its log in the stack folder: '

    public constructor(private readonly stackDir: string, private readonly exec: IExecFile = new NodeExecFile())
    {
        mkdirSync(stackDir, { recursive: true })
    }

    public async Launch(spec: DevHostServiceSpec): Promise<IRunningService>
    {
        const R = NodeDevHostRuntime
        const log = openSync(join(this.stackDir, spec.Name + R.LogSuffix), R.AppendFlag)
        const child = spawn(process.execPath, [spec.TsxCli, spec.Script], { cwd: spec.Cwd, env: spec.Env, detached: true, stdio: ['ignore', log, log], windowsHide: true })
        writeFileSync(join(this.stackDir, spec.Name + R.PidSuffix), String(child.pid), R.Utf8)
        child.unref()
        const stop = async (): Promise<void> => new ProcessTree(this.exec).Kill(child.pid as number)
        const deadline = Date.now() + R.DeadlineMs
        while (spec.Ready.Kind !== DevHostReadyKind.None)
        {
            if (child.exitCode !== null)
            {
                throw new Error(R.ExitedPrefix + spec.Name)
            }
            if (await this.Ready(spec))
            {
                break
            }
            if (Date.now() >= deadline)
            {
                await stop()
                throw new Error(R.NotReadyPrefix + spec.Name)
            }
            await new Promise<void>(done => setTimeout(done, R.PollMs))
        }
        return { Name: spec.Name, Stop: stop }
    }

    public WriteSecretFile(name: string, content: string): string
    {
        const R = NodeDevHostRuntime
        const file = join(this.stackDir, name)
        writeFileSync(file, content, { encoding: R.Utf8, mode: R.OwnerOnlyMode })
        return file
    }

    public EnsureTlsMaterial(name: string, hosts: readonly string[]): TlsMaterial
    {
        const material = DevCa.EnsureAt(join(this.stackDir, name), hosts)
        return { CertFile: material.certFile, KeyFile: material.keyFile, CaFile: material.caFile }
    }

    private async Ready(spec: DevHostServiceSpec): Promise<boolean>
    {
        const ready = spec.Ready
        return ready.Kind === DevHostReadyKind.Http ? NodeDevHostRuntime.Answers(ready.Url as string) : NodeDevHostRuntime.Accepts(ready.Port as number)
    }

    private static async Answers(url: string): Promise<boolean>
    {
        try
        {
            const response = await fetch(url)
            await response.text()
            return response.ok
        }
        catch
        {
            return false
        }
    }

    private static Accepts(port: number): Promise<boolean>
    {
        const R = NodeDevHostRuntime
        return new Promise(done =>
        {
            const socket = createConnection({ host: R.Loopback, port })
            socket.once(R.ConnectEvent, () =>
            {
                socket.destroy()
                done(true)
            })
            socket.once(R.ErrorEvent, () => done(false))
        })
    }
}

/** The customer admin the local central login signs in: its central-login subject and email (the ledger statement names it). */
export interface CustomerAdmin
{
    readonly Subject: string
    readonly Email: string
}

/** One HTTP POST, injectable (the global `fetch` by default). */
export type PostFunction = (url: string, init: RequestInit) => Promise<Response>

/**
 * The customer's path to a Hosted hive on the LOCAL console: its customer API on the internal listener
 * (`/internal/customer/v1/<operation>`, the link bearer plus the customer admin's central-login token, exactly what the
 * platform edge relays for a cabinet), the token signed by the local central login. Nothing here names a platform host.
 * The console's address comes from the placement's own cluster through a kubectl port-forward to its ingress-nginx.
 */
export class LocalConsolePlacementClient implements IPlacementClient
{
    public static readonly CreateTenantOp = 'create-tenant'
    public static readonly ListTenantsOp = 'list-tenants'
    public static readonly StartEnrolmentOp = 'start-enrolment'
    public static readonly ListHivesOp = 'list-hives'
    public static readonly ClientIdField = 'ClientId'
    public static readonly TenantIdField = 'TenantId'
    public static readonly DisplayNameField = 'DisplayName'
    public static readonly LevelField = 'Level'
    public static readonly HostedLevel = 'hosted'
    private static readonly MethodPost = 'POST'
    private static readonly ContentTypeHeader = 'content-type'
    private static readonly JsonType = 'application/json'
    private static readonly NoRedirects: RequestRedirect = 'manual'
    private static readonly TimeoutMs = 30_000
    private static readonly TenantsField = 'Tenants'
    private static readonly HivesField = 'Hives'
    private static readonly PlacementIdField = 'PlacementId'
    private static readonly CodeField = 'code'
    private static readonly FailedPrefix = 'the customer API '
    private static readonly FailedMiddle = ' answered status '
    private static readonly CodeSeparator = ': '
    private static readonly NoPlacementMessage = 'the customer API answered no placement id'
    private static readonly HostsCondition = 'the placed cluster to list its console and sign-in ingresses'
    private static readonly NotYet = 'not yet'
    private static readonly HostsBudgetMs = 3 * 60_000
    private static readonly HostsPollMs = 5_000

    private reach: ConsoleReach | undefined

    public constructor(
        private readonly base: string,
        private readonly secretFile: string,
        private readonly tokens: ICentralLoginTokens,
        private readonly admin: CustomerAdmin,
        private readonly clientId: string,
        private readonly clusters: HostedClusters,
        private readonly waiter: Waiter,
        private readonly post: PostFunction = fetch)
    {
    }

    public async StartHosted(tenant: string): Promise<string>
    {
        const C = LocalConsolePlacementClient
        const known = await this.Call(C.ListTenantsOp, { [C.ClientIdField]: this.clientId })
        const tenants = (known[C.TenantsField] ?? []) as ReadonlyArray<Record<string, unknown>>
        if (!tenants.some(candidate => candidate[C.TenantIdField] === tenant))
        {
            await this.Call(C.CreateTenantOp, { [C.ClientIdField]: this.clientId, [C.TenantIdField]: tenant, [C.DisplayNameField]: tenant })
        }
        const start = await this.Call(C.StartEnrolmentOp, { [C.ClientIdField]: this.clientId, [C.TenantIdField]: tenant, [C.LevelField]: C.HostedLevel })
        const placement = start[C.PlacementIdField]
        if (typeof placement !== 'string' || placement.length === 0)
        {
            throw new Error(C.NoPlacementMessage)
        }
        return placement
    }

    /** The ids of the client's tenants (a read: it changes nothing). */
    public async ListTenantIds(): Promise<readonly string[]>
    {
        const C = LocalConsolePlacementClient
        const known = await this.Call(C.ListTenantsOp, { [C.ClientIdField]: this.clientId })
        return ((known[C.TenantsField] ?? []) as ReadonlyArray<Record<string, unknown>>).map(tenant => String(tenant[C.TenantIdField]))
    }

    public async ListHives(): Promise<readonly HiveView[]>
    {
        const C = LocalConsolePlacementClient
        const answer = await this.Call(C.ListHivesOp, { [C.ClientIdField]: this.clientId, [C.TenantIdField]: null })
        return (answer[C.HivesField] ?? []) as HiveView[]
    }

    public async ConsoleUrlOf(placementId: string): Promise<string>
    {
        const C = LocalConsolePlacementClient
        const hosted = this.clusters.For(placementId)
        await hosted.EnsureKubeconfig()
        const hosts = await this.waiter.Until(C.HostsCondition, async () =>
        {
            const consoleHost = await hosted.ConsoleHost()
            const idpHost = await hosted.IdpHost()
            return consoleHost !== undefined && idpHost !== undefined ? WaitObservation.Met({ Console: consoleHost, Idp: idpHost }, consoleHost) : WaitObservation.NotYet<{ Console: string, Idp: string }>(C.NotYet)
        }, C.HostsBudgetMs, C.HostsPollMs)
        hosted.AddHostAliases([hosts.Console, hosts.Idp])
        await this.reach?.Stop()
        this.reach = hosted.StartConsoleReach(HostedCluster.ConsolePort)
        return HostedCluster.ConsoleUrl(hosts.Console, HostedCluster.ConsolePort)
    }

    public async Close(): Promise<void>
    {
        await this.reach?.Stop()
        this.reach = undefined
        this.clusters.Aliases.Remove()
    }

    /** One customer operation on the local console, as the customer admin; answers the JSON object. */
    private async Call(operation: string, body: Record<string, unknown>): Promise<Record<string, unknown>>
    {
        const C = LocalConsolePlacementClient
        const credential = CustomerApiLink.CredentialFromFile(this.secretFile)
        const token = await this.tokens.MintAdminToken(this.admin.Subject, this.admin.Email)
        const response = await this.post(this.base + CustomerApiLink.InternalPathOf(operation as never), {
            method: C.MethodPost,
            headers: { ...CustomerCallAuthenticator.Headers(credential, token), [C.ContentTypeHeader]: C.JsonType },
            body: JSON.stringify(body),
            redirect: C.NoRedirects,
            signal: AbortSignal.timeout(C.TimeoutMs),
        })
        const text = await response.text()
        const parsed = OperatorApiClient.ParseObject(text) ?? {}
        if (response.status !== 200)
        {
            throw new Error(C.FailedPrefix + operation + C.FailedMiddle + String(response.status) + C.CodeSeparator + String(parsed[C.CodeField] ?? ''))
        }
        return parsed
    }
}

/** The real seams and options of the dev host. */
export class DevHostAdapters
{
    public static readonly StackDirEnv = 'PRAGMATIC_DEV_HOST_STACK_DIR'
    public static readonly DataRootEnv = 'PRAGMATIC_DEV_DATA_ROOT'
    public static readonly OperatorPasswordFileEnv = 'PRAGMATIC_DEV_OPERATOR_PASSWORD_FILE'
    public static readonly DatabaseUrlFileEnv = 'PRAGMATIC_ADMIN_DATABASE_URL_FILE'
    public static readonly OperatorEmail = 'admin@control-plane.test'
    public static readonly DevClientId = 'dev-client'
    public static readonly DevAdminSubject = 'dev-customer-admin'
    public static readonly DevAdminEmail = 'admin@dev.test'
    private static readonly DevStackRelative: readonly string[] = ['.pragmatic', 'dev-stack']
    private static readonly HostFolder = 'host'
    private static readonly DataFolder = 'data'
    private static readonly OperatorPasswordName = 'operator-password'
    private static readonly MissingEnvPrefix = 'set this environment variable: '

    /** The options from the environment: where the stack keeps its files, the console's database URL file and operator password file. */
    public static OptionsFromEnvironment(env: NodeJS.ProcessEnv): DevHostOptions
    {
        const A = DevHostAdapters
        const base = join(homedir(), ...A.DevStackRelative)
        const dataRoot = resolve(env[A.DataRootEnv] ?? join(base, A.DataFolder))
        return {
            StackDir: resolve(env[A.StackDirEnv] ?? join(base, A.HostFolder)),
            DataRoot: dataRoot,
            DatabaseUrlFile: A.Required(env, A.DatabaseUrlFileEnv),
            OperatorEmail: A.OperatorEmail,
            OperatorPasswordFile: env[A.OperatorPasswordFileEnv] ?? join(dataRoot, A.OperatorPasswordName),
            ConsoleEnv: {},
            CustomerClientId: A.DevClientId,
            CustomerAdminSubject: A.DevAdminSubject,
            CustomerAdminEmail: A.DevAdminEmail,
        }
    }

    public static Seams(options: DevHostOptions): DevHostSeams
    {
        const central = new LocalCentralLogin(options.StackDir)
        const runner = new NodeProcessRunner()
        return {
            Hosts: new OperatorHostAgentClient(new OperatorApiClient(DevHostNames.OperatorBase), options.OperatorEmail, options.OperatorPasswordFile),
            Kind: new KindCliRunner(),
            Placement: new LocalConsolePlacementClient(DevHostNames.InternalApiBase, join(options.StackDir, DevHostNames.CustomerApiSecretFile), central,
                { Subject: options.CustomerAdminSubject, Email: options.CustomerAdminEmail }, options.CustomerClientId, new HostedClusters(runner, runner), new Waiter()),
            Runtime: new NodeDevHostRuntime(options.StackDir),
            CentralLogin: central,
            Releases: new OperatorReleaseCatalogue(new OperatorApiClient(DevHostNames.OperatorBase), options.OperatorEmail, options.OperatorPasswordFile),
        }
    }

    private static Required(env: NodeJS.ProcessEnv, name: string): string
    {
        const value = env[name]
        if (value === undefined || value.length === 0)
        {
            throw new Error(DevHostAdapters.MissingEnvPrefix + name)
        }
        return value
    }
}
