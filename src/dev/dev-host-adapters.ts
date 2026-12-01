/**
 * The real ends of the DevHost seams (dev-host.ts): the operator's host routes, the kind CLI, the detached-process runtime
 * and the customer's cabinet path. Nothing here is unit-tested against a live system; the cabinet path's request shapes are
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
import { CabinetPage } from '../journey/drivers/cabinet-page.js'
import { CentralLoginPage } from '../journey/drivers/central-login-page.js'
import { CustomerSession } from '../journey/drivers/customer-session.js'
import { JourneyBrowser } from '../journey/drivers/journey-browser.js'
import type { IJourneyPage } from '../journey/drivers/journey-page.js'
import { Evidence, EvidenceFilter } from '../journey/evidence.js'
import { JourneyConfig } from '../journey/journey-config.js'
import { JourneyPath } from '../journey/journey-path.js'
import { HostedCluster, HostedClusters, type ConsoleReach } from '../journey/live/hosted-cluster.js'
import { JourneyIdentity } from '../journey/live/journey-identity.js'
import { NodeProcessRunner } from '../journey/live/process-runner.js'
import { LegAbort, WaitObservation, Waiter } from '../journey/waiter.js'
import {
    DevHostNames, DevHostReadyKind,
    type DevHostOptions, type DevHostSeams, type DevHostServiceSpec, type HiveView, type HostReport, type IDevHostRuntime, type IHostAgentClient, type IKindRunner, type IPlacementClient, type IRunningService, type TlsMaterial,
} from './dev-host.js'

/** The operator API the host routes need (OperatorApiClient is one). */
export interface IHostRouteApi
{
    Login(email: string, password: string): Promise<void>
    Call(method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> | undefined }>
    CallJson(method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }>
}

/** The signed-in cabinet account page of a customer (CustomerSession is one). */
export interface IAccountPages
{
    AccountPage(clientName: string): Promise<IJourneyPage>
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

/** The kind CLI: the cluster names and `delete cluster --name`. */
export class KindCliRunner implements IKindRunner
{
    private static readonly Kind = 'kind'
    private static readonly GetArgs: readonly string[] = ['get', 'clusters']
    private static readonly DeleteArgs: readonly string[] = ['delete', 'cluster', '--name']
    private static readonly NewLine = /\r?\n/

    public constructor(private readonly exec: IExecFile = new NodeExecFile())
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
        await this.exec.Run(K.Kind, [...K.DeleteArgs, name])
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

    public EnsureTlsMaterial(name: string, host: string): TlsMaterial
    {
        const material = DevCa.EnsureAt(join(this.stackDir, name), host)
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

/**
 * The customer's path to a Hosted hive, as the journey's PlaceHostedLeg drives it: the cabinet's `/api/cabinet/` operations
 * posted from the signed-in account page (the cabinet UI does not offer level `hosted`), and the console reached through a
 * kubectl port-forward to the placement's ingress-nginx with its hosts aliased to the loopback.
 */
export class CabinetPlacementClient implements IPlacementClient
{
    public static readonly AccountOp = '/api/cabinet/account'
    public static readonly StartEnrolmentOp = '/api/cabinet/start-enrolment'
    public static readonly ListHivesOp = '/api/cabinet/list-hives'
    public static readonly ClientIdField = 'ClientId'
    public static readonly TenantIdField = 'TenantId'
    public static readonly LevelField = 'Level'
    public static readonly HostedLevel = 'hosted'
    private static readonly HivesField = 'Hives'
    private static readonly ClientsField = 'Client'
    private static readonly PlacementIdField = 'PlacementId'
    private static readonly NoClientMessage = 'the cabinet account names no client'
    private static readonly NoPlacementMessage = 'the cabinet answered no placement id'
    private static readonly HostsCondition = 'the placed cluster to list its console and sign-in ingresses'
    private static readonly NotYet = 'not yet'
    private static readonly HostsBudgetMs = 3 * 60_000
    private static readonly HostsPollMs = 5_000

    private page: IJourneyPage | undefined
    private clientId: string | undefined
    private reach: ConsoleReach | undefined

    public constructor(
        private readonly session: IAccountPages,
        private readonly clientName: string,
        private readonly clusters: HostedClusters,
        private readonly waiter: Waiter,
        private readonly onClose: () => Promise<void> = async () => undefined)
    {
    }

    public async StartHosted(tenant: string): Promise<string>
    {
        const C = CabinetPlacementClient
        const page = await this.Page()
        const start = await page.PostJson(C.StartEnrolmentOp, { [C.ClientIdField]: await this.ClientId(), [C.TenantIdField]: tenant, [C.LevelField]: C.HostedLevel }) as { PlacementId?: string | null }
        if (start.PlacementId === undefined || start.PlacementId === null)
        {
            throw new Error(C.NoPlacementMessage)
        }
        return start.PlacementId
    }

    public async ListHives(): Promise<readonly HiveView[]>
    {
        const C = CabinetPlacementClient
        const page = await this.Page()
        // The cabinet answers list-hives as { Hives: [...] }, not a bare array.
        const answer = await page.PostJson(C.ListHivesOp, { [C.ClientIdField]: await this.ClientId(), [C.TenantIdField]: null }) as Record<string, HiveView[] | undefined>
        return answer[C.HivesField] ?? []
    }

    public async ConsoleUrlOf(placementId: string): Promise<string>
    {
        const C = CabinetPlacementClient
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
        await this.onClose()
    }

    private async Page(): Promise<IJourneyPage>
    {
        this.page ??= await this.session.AccountPage(this.clientName)
        return this.page
    }

    private async ClientId(): Promise<string>
    {
        const C = CabinetPlacementClient
        if (this.clientId === undefined)
        {
            const account = await (await this.Page()).PostJson(C.AccountOp, {}) as { Client?: { ClientId?: string } }
            const id = account[C.ClientsField]?.ClientId
            if (id === undefined)
            {
                throw new Error(C.NoClientMessage)
            }
            this.clientId = id
        }
        return this.clientId
    }
}

/** Builds the cabinet client from the journey's configuration on first use (a host started only to be enrolled needs no browser). */
export class LazyPlacementClient implements IPlacementClient
{
    private inner: IPlacementClient | undefined

    public constructor(private readonly create: () => IPlacementClient)
    {
    }

    public StartHosted(tenant: string): Promise<string>
    {
        return this.Inner().StartHosted(tenant)
    }

    public ListHives(): Promise<readonly HiveView[]>
    {
        return this.Inner().ListHives()
    }

    public ConsoleUrlOf(placementId: string): Promise<string>
    {
        return this.Inner().ConsoleUrlOf(placementId)
    }

    public async Close(): Promise<void>
    {
        await this.inner?.Close()
        this.inner = undefined
    }

    private Inner(): IPlacementClient
    {
        this.inner ??= this.create()
        return this.inner
    }
}

/** The real seams and options of the dev host. */
export class DevHostAdapters
{
    public static readonly StackDirEnv = 'PRAGMATIC_DEV_HOST_STACK_DIR'
    public static readonly DataRootEnv = 'PRAGMATIC_DEV_DATA_ROOT'
    public static readonly OperatorPasswordFileEnv = 'PRAGMATIC_DEV_OPERATOR_PASSWORD_FILE'
    public static readonly CustomerClientEnv = 'PRAGMATIC_DEV_HOST_CUSTOMER_CLIENT'
    public static readonly DatabaseUrlFileEnv = 'PRAGMATIC_ADMIN_DATABASE_URL_FILE'
    public static readonly OperatorEmail = 'admin@control-plane.test'
    private static readonly DevStackRelative: readonly string[] = ['.pragmatic', 'dev-stack']
    private static readonly HostFolder = 'host'
    private static readonly DataFolder = 'data'
    private static readonly OperatorPasswordName = 'operator-password'
    private static readonly EvidenceFolder = 'placement-evidence'
    private static readonly ForbiddenFrameHosts: readonly string[] = ['paddle.com']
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
        }
    }

    public static Seams(options: DevHostOptions, env: NodeJS.ProcessEnv = process.env): DevHostSeams
    {
        const A = DevHostAdapters
        return {
            Hosts: new OperatorHostAgentClient(new OperatorApiClient(DevHostNames.OperatorBase), options.OperatorEmail, options.OperatorPasswordFile),
            Kind: new KindCliRunner(),
            Placement: new LazyPlacementClient(() => A.CabinetClient(options, env)),
            Runtime: new NodeDevHostRuntime(options.StackDir),
        }
    }

    /** The journey's customer session on the cabinet, for the account named by PRAGMATIC_DEV_HOST_CUSTOMER_CLIENT. */
    private static CabinetClient(options: DevHostOptions, env: NodeJS.ProcessEnv): IPlacementClient
    {
        const A = DevHostAdapters
        const config = JourneyConfig.Load(env)
        const seed = JourneyConfig.ReadSecretFile(config.RequireFile(JourneyConfig.PasswordSeedFileEnv))
        const identity = new JourneyIdentity(JourneyPath.Hosted, config.EmailDomain, seed)
        const loginHost = new URL(config.CentralIssuer).host
        const filter = new EvidenceFilter([new URL(config.WebsiteUrl).hostname, new URL(config.CabinetUrl).hostname, new URL(config.CentralIssuer).hostname], A.ForbiddenFrameHosts)
        filter.AddSecret(seed)
        filter.AddSecret(identity.Password)
        const evidence = new Evidence(join(options.StackDir, A.EvidenceFolder), filter)
        const abort = new LegAbort()
        const waiter = new Waiter(undefined, undefined, abort)
        const browser = new JourneyBrowser(evidence, config.Headed, abort)
        const session = new CustomerSession(browser, new CabinetPage(config.CabinetUrl, waiter), new CentralLoginPage(loginHost, waiter), identity, loginHost, waiter)
        const runner = new NodeProcessRunner()
        return new CabinetPlacementClient(session, A.Required(env, A.CustomerClientEnv), new HostedClusters(runner, runner, undefined, abort), waiter, () => browser.Close())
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
