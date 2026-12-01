/**
 * The local development host (DevHost): the platform admin console (infra target `hosted`), the platform edge, a TLS front
 * for the edge's channel, and the host agent, each started from the source of its own repository, enrolled with a dev host
 * code and waited for until it has made its first capacity report. A hive is then PLACED on it the way a customer asks for
 * one in production (DevHostHandle.PlaceHive): a customer admin's central-login token and the console's customer API
 * `start-enrolment` at level `hosted`, the host agent places it, and `list-hives` shows it Healthy. The stack is hermetic:
 * its own central-login issuer (LocalCentralLogin, a local OIDC issuer the console is configured to trust) and the LOCAL
 * console's customer API are used, never the platform's cabinet or login. No operator route places a hive; the operator
 * routes this uses are the host ones only (`POST /api/hosts/enrolment-code`, `GET /api/hosts`).
 *
 *   npx tsx src/dev/dev-host.ts up [--place <tenant>]   # start the host; place a hive when asked; hold until Ctrl-C
 *
 * Everything that touches the world sits behind a seam (DevHostSeams): the host API (IHostAgentClient), the kind CLI
 * (IKindRunner), the customer's path to the local console (IPlacementClient), the central-login issuer (ICentralLogin) and the process runtime (IDevHostRuntime), so the class
 * is unit-tested with fakes; the real ones are in dev-host-adapters.ts. The host agent keeps its state in a POSIX
 * directory: run this where the host agent runs (WSL on the hive laptop, Linux).
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RepositoryRoots } from '../stack/repository-roots.js'
import { TenantPlaneTlsFront } from '../live-loop/tenant-plane-tls-front.js'
import { Waiter, WaitObservation } from '../journey/waiter.js'

/** One host as the operator's `GET /api/hosts` lists it (the fields the wait reads). */
export interface HostReport
{
    readonly Id: string
    readonly Machine: string
    readonly LastReportAt: string | null
    readonly FreeSlots: number
    readonly Health: string | null
}

/** One hive as the cabinet lists it (the fields PlaceHive reads). */
export interface HiveView
{
    readonly HiveId: string
    readonly Level: string
    readonly Health: string
}

/** Seam (a): the operator's host routes. */
export interface IHostAgentClient
{
    /** Issues one host enrolment code (answered once, never stored by the platform). */
    IssueEnrolmentCode(): Promise<string>
    ListHosts(): Promise<readonly HostReport[]>
}

/** Seam (b): the kind CLI. */
export interface IKindRunner
{
    ListClusters(): Promise<readonly string[]>
    DeleteCluster(name: string): Promise<void>
    /** Maps `hostname` to the kind network gateway (the dev host) in `cluster`'s CoreDNS, so the hive's pods reach the dev host's channel (C5.3). */
    MapHostToGateway(cluster: string, hostname: string): Promise<void>
}

/** Seam (c): the customer's path to a Hosted hive (the local console's customer API, for a customer admin's central-login token). */
export interface IPlacementClient
{
    /** The customer API's `start-enrolment` at level `hosted` for `tenant` (the tenant is created first when missing); answers the placement id. */
    StartHosted(tenant: string): Promise<string>
    /** The customer API's `list-hives` of the customer's client. */
    ListHives(): Promise<readonly HiveView[]>
    /** The address the placement's console answers at from this machine. */
    ConsoleUrlOf(placementId: string): Promise<string>
    /** Releases whatever the client holds (a browser, a port-forward). */
    Close(): Promise<void>
}

/** Where the console verifies customer admins' tokens: the central-login issuer, the audience, the CA its https certificate chains to. */
export interface CentralLoginEndpoint
{
    readonly Issuer: string
    readonly Audience: string
    readonly CaFile: string
}

/** Seam (e): the central-login issuer the console trusts (a local one for a hermetic stack). */
export interface ICentralLogin
{
    Start(): Promise<CentralLoginEndpoint>
    Close(): Promise<void>
}

/** Seam (f): the operator's release catalogue — a Hosted placement installs a verified release, so the catalogue must offer one. */
export interface IReleaseCatalogue
{
    /** Refreshes the catalogue from the registry so a verified release is offered; rejects, naming the catalogue, when the refresh is refused. */
    Refresh(): Promise<void>
}

/** Signs the customer admin's central-login ID token. */
export interface ICentralLoginTokens
{
    MintAdminToken(subject: string, email: string): Promise<string>
}

/** The certificate files of a development TLS server. */
export interface TlsMaterial
{
    readonly CertFile: string
    readonly KeyFile: string
    readonly CaFile: string
}

/** A service the runtime started. */
export interface IRunningService
{
    readonly Name: string
    Stop(): Promise<void>
}

/** Seam (d): starting processes and keeping the stack folder's files. */
export interface IDevHostRuntime
{
    /** Starts the service detached and answers once its readiness holds (it fails when the process exits first). */
    Launch(spec: DevHostServiceSpec): Promise<IRunningService>
    /** An owner-only file of the stack folder holding `content`; answers its path. Never logged. */
    WriteSecretFile(name: string, content: string): string
    /** A development certificate for `host` under the stack folder, created when missing. */
    EnsureTlsMaterial(name: string, hosts: readonly string[]): TlsMaterial
}

export interface DevHostSeams
{
    readonly Hosts: IHostAgentClient
    readonly Kind: IKindRunner
    readonly Placement: IPlacementClient
    readonly Runtime: IDevHostRuntime
    readonly CentralLogin: ICentralLogin
    readonly Releases: IReleaseCatalogue
}

/** How the runtime knows a service is up. */
export enum DevHostReadyKind
{
    Http = 'http',
    Port = 'port',
    None = 'none',
}

export interface DevHostReadiness
{
    readonly Kind: DevHostReadyKind
    readonly Url?: string
    readonly Port?: number
}

/** How one service starts: a script of its repository run by that repository's own `tsx`. */
export interface DevHostServiceSpec
{
    /** Names the service's log and pid files in the stack folder. */
    readonly Name: string
    readonly Script: string
    readonly Cwd: string
    readonly TsxCli: string
    readonly Env: NodeJS.ProcessEnv
    readonly Ready: DevHostReadiness
}

/** What the host needs from its caller: where its state lives and the console's own files. */
export interface DevHostOptions
{
    readonly StackDir: string
    readonly DataRoot: string
    readonly DatabaseUrlFile: string
    readonly OperatorEmail: string
    readonly OperatorPasswordFile: string
    /** Extra console settings (the release catalogue's credential file, the clients ledger's secret file, ...). */
    readonly ConsoleEnv: NodeJS.ProcessEnv
    /** The platform signing key's public half (Ed25519 SPKI PEM) the host agent pins; default `<DataRoot>/keys/platform-signing.pub`, which the console writes at its start. */
    readonly TrustRootFile?: string
    /** The host agent's state directory (an absolute POSIX path, on a filesystem that keeps file modes); default `<StackDir>/host-state`. */
    readonly HostStateDir?: string
    /** The client the customer admin administers (its ledger statement names the admin) and that admin's central-login identity. */
    readonly CustomerClientId: string
    readonly CustomerAdminSubject: string
    readonly CustomerAdminEmail: string
}

/** A hive PlaceHive placed: the cabinet's id, the console's address, and the placement's cluster. */
export interface PlacedHive
{
    readonly HiveId: string
    readonly ConsoleUrl: string
    readonly PlacementId: string
    /** The kubeconfig context of the placement's cluster. */
    readonly KubeContext: string
}

/** The fixed names and ports of the dev host. */
export class DevHostNames
{
    public static readonly ConsoleService = 'control-plane'
    public static readonly EdgeService = 'edge'
    public static readonly TlsFrontService = 'tls-front'
    public static readonly HostAgentService = 'host-agent'
    public static readonly EnrolmentCodeFile = 'host-enrolment-code'
    public static readonly InternalSecretFile = 'internal-api-secret'
    public static readonly CustomerApiSecretFile = 'customer-api-secret'
    public static readonly SealingKeyFile = 'platform-sealing-key'
    public static readonly ChannelTlsName = 'channel-tls'
    public static readonly ChannelHost = 'localhost'
    /** The name a placement cluster's pods reach the dev host's channel by: resolved to the kind network gateway in that cluster's CoreDNS (C5.3). */
    public static readonly PodReachableChannelHost = 'host.docker.internal'
    public static readonly OperatorPort = 7000
    public static readonly AgentChannelPort = 7001
    public static readonly InternalApiPort = 7002
    /** The https front of the edge's channel: the host agent requires an https channel URL. */
    public static readonly ChannelTlsPort = 7003
    /** The local central-login issuer (https, its own development CA) and the audience the console requires of its tokens. */
    public static readonly CentralLoginPort = 7004
    public static readonly CentralIssuer = 'https://localhost:7004/realms/central'
    public static readonly CentralAudience = 'pragmatic-cabinet'
    public static readonly OperatorBase = 'http://127.0.0.1:7000'
    public static readonly InternalApiBase = 'http://127.0.0.1:7002'
    public static readonly EdgeBase = 'http://127.0.0.1:7001'
    public static readonly ChannelUrl = 'https://localhost:7003'
    /** The channel URL a placed Hosted hive's agent dials (pod-reachable name on the hive's cluster); the host agent itself uses the loopback ChannelUrl. */
    public static readonly HiveChannelUrl = 'https://host.docker.internal:7003'
    /** Hermetic stack: placed hives pull their environment images from ghcr.io (by the release digests, under the same registry
     *  grant their own pods use), not the production image proxy registry.pragmatic-tech.ai this stack has no credentials for. */
    public static readonly HiveImageProxyRegistry = 'ghcr.io'
    public static readonly ClusterPrefix = 'pragmatic-hosted-'
    public static readonly KubeContextPrefix = 'kind-pragmatic-hosted-'
    public static readonly MachineName = 'dev-host'
    public static readonly MeshAddress = '127.0.0.1'
    public static readonly HiveSlots = '1'
    /** The host's API-server ports: apart from the journey's 28443/28444 and kind's own range. */
    public static readonly PortRange = '28600-28699'
    public static readonly HostStateDirName = 'host-state'
    public static readonly DefaultTrustRootRelative: readonly string[] = ['keys', 'platform-signing.pub']
    public static readonly PingPath = '/api/ping'
    public static readonly HealthzPath = '/healthz'
}

/** The services of the dev host as start specs, each from its own repository (RepositoryRoots). */
export class DevHostServices
{
    public static readonly PlatformAdmin = 'pragmatic-platform-admin'
    public static readonly PlatformEdge = 'pragmatic-platform-edge'
    public static readonly HostAgent = 'pragmatic-host-agent'
    public static readonly ConsoleScript = join('src', 'server.ts')
    public static readonly EdgeScript = join('src', 'bin', 'pragmatic-platform-edged.ts')
    public static readonly HostAgentScript = join('src', 'bin', 'pragmatic-host-agentd.ts')
    public static readonly TlsFrontScript = join('src', 'live-loop', 'tenant-plane-tls-front.ts')
    public static readonly TsxCliRelative: readonly string[] = ['node_modules', 'tsx', 'dist', 'cli.mjs']
    private static readonly AdminRole = 'admin'
    private static readonly HostedTarget = 'hosted'
    private static readonly FalseValue = 'false'
    private static readonly LoopbackBind = '127.0.0.1'
    private static readonly AnyBind = '0.0.0.0'

    public constructor(private readonly roots: RepositoryRoots, private readonly options: DevHostOptions)
    {
    }

    /** The console: role admin, infra target hosted, operator :7000 and the internal API :7002 on loopback. */
    public Console(base: NodeJS.ProcessEnv, internalSecretFile: string, customerApiSecretFile: string, central: CentralLoginEndpoint, sealingKeyFile: string): DevHostServiceSpec
    {
        const S = DevHostServices
        const N = DevHostNames
        const root = this.roots.Of(S.PlatformAdmin)
        return {
            Name: N.ConsoleService,
            Script: S.ConsoleScript,
            Cwd: root,
            TsxCli: join(root, ...S.TsxCliRelative),
            Env: {
                ...base,
                ...this.options.ConsoleEnv,
                PRAGMATIC_CONTROL_PLANE_ROLE: S.AdminRole,
                PRAGMATIC_ADMIN_INFRA_TARGET: S.HostedTarget,
                PRAGMATIC_ADMIN_DATA_ROOT: this.options.DataRoot,
                PRAGMATIC_ADMIN_DATABASE_URL_FILE: this.options.DatabaseUrlFile,
                PRAGMATIC_ADMIN_PORT: String(N.OperatorPort),
                PRAGMATIC_ADMIN_OPERATOR_EMAIL: this.options.OperatorEmail,
                PRAGMATIC_ADMIN_OPERATOR_PASSWORD_FILE: this.options.OperatorPasswordFile,
                PRAGMATIC_ADMIN_SECURE_COOKIE: S.FalseValue,
                PRAGMATIC_ADMIN_INTERNAL_PORT: String(N.InternalApiPort),
                PRAGMATIC_ADMIN_INTERNAL_BIND: S.LoopbackBind,
                PRAGMATIC_INTERNAL_API_SECRET_FILE: internalSecretFile,
                // The customer API link and the central login that signs the customer admin in (a local issuer, its own CA).
                PRAGMATIC_ADMIN_CUSTOMER_API_SECRET_FILE: customerApiSecretFile,
                // The X25519 key host agents seal cluster credentials to: without it the console takes no hosts.
                PRAGMATIC_ADMIN_SEALING_KEY_FILE: sealingKeyFile,
                PRAGMATIC_ADMIN_CENTRAL_ISSUER: central.Issuer,
                PRAGMATIC_ADMIN_CENTRAL_AUDIENCE: central.Audience,
                PRAGMATIC_ADMIN_OIDC_CA_BUNDLE: central.CaFile,
                PRAGMATIC_AGENT_CHANNEL_PORT: String(N.AgentChannelPort),
                // The https address engines and host agents reach the edge at: it turns the signed agent exchange on.
                // Advertised to agents as the channel to use after enrolment; must be reachable from a placed hive's pods
                // (host.docker.internal → the kind gateway in the cluster's CoreDNS) and from the host agent (→ 127.0.0.1). C5.3.
                PRAGMATIC_AGENT_CHANNEL_URL: N.HiveChannelUrl,
            },
            Ready: { Kind: DevHostReadyKind.Http, Url: N.OperatorBase + N.PingPath },
        }
    }

    /** The edge: the agent channel on :7001, answered through the console's internal API. */
    public Edge(base: NodeJS.ProcessEnv, internalSecretFile: string): DevHostServiceSpec
    {
        const S = DevHostServices
        const N = DevHostNames
        const root = this.roots.Of(S.PlatformEdge)
        return {
            Name: N.EdgeService,
            Script: S.EdgeScript,
            Cwd: root,
            TsxCli: join(root, ...S.TsxCliRelative),
            Env: {
                ...base,
                PRAGMATIC_AGENT_CHANNEL_PORT: String(N.AgentChannelPort),
                PRAGMATIC_AGENT_CHANNEL_BIND: S.AnyBind,
                PRAGMATIC_EDGE_ADMIN_URL: N.InternalApiBase,
                PRAGMATIC_INTERNAL_API_SECRET_FILE: internalSecretFile,
            },
            Ready: { Kind: DevHostReadyKind.Http, Url: N.EdgeBase + N.HealthzPath },
        }
    }

    /** The https front of the edge's channel (this repository's relay script): :7003 to :7001, a development certificate. */
    public TlsFront(base: NodeJS.ProcessEnv, tls: TlsMaterial): DevHostServiceSpec
    {
        const S = DevHostServices
        const N = DevHostNames
        return {
            Name: N.TlsFrontService,
            Script: S.TlsFrontScript,
            Cwd: RepositoryRoots.OwnRoot,
            TsxCli: join(RepositoryRoots.OwnRoot, ...S.TsxCliRelative),
            Env: {
                ...base,
                [TenantPlaneTlsFront.PortEnvVar]: String(N.ChannelTlsPort),
                [TenantPlaneTlsFront.BindEnvVar]: S.AnyBind,
                [TenantPlaneTlsFront.TargetPortEnvVar]: String(N.AgentChannelPort),
                [TenantPlaneTlsFront.CertFileEnvVar]: tls.CertFile,
                [TenantPlaneTlsFront.KeyFileEnvVar]: tls.KeyFile,
            },
            Ready: { Kind: DevHostReadyKind.Port, Port: N.ChannelTlsPort },
        }
    }

    /**
     * The host agent from its source: its settings are environment variables (state directory, https channel URL, machine
     * name, mesh address, slots, API-server port range); the one-time enrolment code and the pinned trust root are FILES.
     * The channel front's CA is trusted through NODE_EXTRA_CA_CERTS.
     */
    public HostAgent(base: NodeJS.ProcessEnv, enrolmentCodeFile: string, tls: TlsMaterial): DevHostServiceSpec
    {
        const S = DevHostServices
        const N = DevHostNames
        const root = this.roots.Of(S.HostAgent)
        return {
            Name: N.HostAgentService,
            Script: S.HostAgentScript,
            Cwd: root,
            TsxCli: join(root, ...S.TsxCliRelative),
            Env: {
                ...base,
                PRAGMATIC_HOST_STATE_DIR: this.options.HostStateDir ?? join(this.options.StackDir, N.HostStateDirName),
                PRAGMATIC_HOST_CHANNEL_URL: N.ChannelUrl,
                PRAGMATIC_HOST_MACHINE_NAME: N.MachineName,
                PRAGMATIC_HOST_MESH_ADDRESS: N.MeshAddress,
                PRAGMATIC_HOST_HIVE_SLOTS: N.HiveSlots,
                PRAGMATIC_HOST_PORT_RANGE: N.PortRange,
                PRAGMATIC_HOST_ENROLMENT_CODE_FILE: enrolmentCodeFile,
                PRAGMATIC_HOST_TRUST_ROOT_FILE: this.options.TrustRootFile ?? join(this.options.DataRoot, ...N.DefaultTrustRootRelative),
                NODE_EXTRA_CA_CERTS: tls.CaFile,
                // The placed hives dial the channel by the pod-reachable name and trust its CA (the dev host's dev CA), C5.3.
                PRAGMATIC_HOST_HIVE_CHANNEL_URL: N.HiveChannelUrl,
                PRAGMATIC_HOST_HIVE_CHANNEL_CA_FILE: tls.CaFile,
                PRAGMATIC_HOST_HIVE_IMAGE_PROXY_REGISTRY: N.HiveImageProxyRegistry,
            },
            Ready: { Kind: DevHostReadyKind.None },
        }
    }
}

/**
 * The dev host. `Start` brings the services up in order (console, edge, channel TLS front), issues the host code into a
 * file, starts the host agent and waits for its first capacity report; the handle it answers places hives and stops it all.
 */
export class DevHost
{
    public static readonly FirstReportBudgetMs = 5 * 60_000
    public static readonly PollMs = 2_000
    private static readonly UpVerb = 'up'
    private static readonly PlaceFlag = '--place'
    private static readonly UsageMessage = 'usage: dev-host.ts up [--place <tenant>]'
    private static readonly FirstReportCondition = 'the host agent\'s first capacity report (an enrolled host with a free slot)'
    private static readonly NotYet = 'not yet'
    private static readonly NoHost = 'no host listed'
    private static readonly HostSeenPrefix = 'host '
    private static readonly HostSeenSuffix = ' has not reported'
    private static readonly UpMessage = '[dev-host] up: operator '
    private static readonly PlacedPrefix = '[dev-host] placed hive '
    private static readonly PlacedMiddle = ' console '
    private static readonly StoppingMessage = '[dev-host] stopping'
    private static readonly InterruptSignal = 'SIGINT'
    private static readonly TermSignal = 'SIGTERM'

    public constructor(
        private readonly seams: DevHostSeams,
        private readonly options: DevHostOptions,
        private readonly waiter: Waiter,
        private readonly roots: RepositoryRoots,
        private readonly environment: NodeJS.ProcessEnv = process.env)
    {
    }

    /** Starts the dev host from the sibling checkouts `roots` names, with the real runtime, host API, kind CLI and cabinet path (options default from the environment). */
    public static async Start(roots: RepositoryRoots, options?: DevHostOptions): Promise<DevHostHandle>
    {
        const { DevHostAdapters } = await import('./dev-host-adapters.js')
        const effective = options ?? DevHostAdapters.OptionsFromEnvironment(process.env)
        return new DevHost(DevHostAdapters.Seams(effective), effective, new Waiter(), roots).Start()
    }

    public async Start(): Promise<DevHostHandle>
    {
        const D = DevHost
        const N = DevHostNames
        const services = new DevHostServices(this.roots, this.options)
        const runtime = this.seams.Runtime
        const baseline = new Set(await this.seams.Kind.ListClusters())
        const running: IRunningService[] = []
        try
        {
            const central = await this.seams.CentralLogin.Start()
            const internalSecretFile = runtime.WriteSecretFile(N.InternalSecretFile, DevHostSecrets.Random())
            const customerApiSecretFile = runtime.WriteSecretFile(N.CustomerApiSecretFile, DevHostSecrets.Random())
            const sealingKeyFile = runtime.WriteSecretFile(N.SealingKeyFile, DevHostSecrets.SealingKeyPem())
            running.push(await runtime.Launch(services.Console(this.environment, internalSecretFile, customerApiSecretFile, central, sealingKeyFile)))
            running.push(await runtime.Launch(services.Edge(this.environment, internalSecretFile)))
            const tls = runtime.EnsureTlsMaterial(N.ChannelTlsName, [N.ChannelHost, N.PodReachableChannelHost])
            running.push(await runtime.Launch(services.TlsFront(this.environment, tls)))
            const code = await this.seams.Hosts.IssueEnrolmentCode()
            const codeFile = runtime.WriteSecretFile(N.EnrolmentCodeFile, code)
            running.push(await runtime.Launch(services.HostAgent(this.environment, codeFile, tls)))
            await this.waiter.Until(D.FirstReportCondition, () => this.FirstReport(), D.FirstReportBudgetMs, D.PollMs)
        }
        catch (error)
        {
            await DevHostHandle.StopAll(running, [], this.seams, undefined)
            throw error
        }
        return new DevHostHandle(this.seams, this.waiter, running, baseline)
    }

    /** CLI: `up [--place <tenant>]` starts the host (placing a hive when asked) and holds until interrupted. */
    public static async Main(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<void>
    {
        const D = DevHost
        if (argv[0] !== D.UpVerb)
        {
            throw new Error(D.UsageMessage)
        }
        const { DevHostAdapters } = await import('./dev-host-adapters.js')
        const handle = await D.Start(RepositoryRoots.FromEnvironment(env), DevHostAdapters.OptionsFromEnvironment(env))
        console.log(D.UpMessage + DevHostNames.OperatorBase)
        const place = argv.indexOf(D.PlaceFlag)
        if (place >= 0)
        {
            const placed = await handle.PlaceHive(argv[place + 1] as string)
            console.log(D.PlacedPrefix + placed.HiveId + D.PlacedMiddle + placed.ConsoleUrl)
        }
        await new Promise<void>(done =>
        {
            const stop = (): void =>
            {
                console.log(D.StoppingMessage)
                done()
            }
            process.once(D.InterruptSignal, stop)
            process.once(D.TermSignal, stop)
        })
        await handle.Stop()
    }

    /** Met once a host has made a capacity report and has a free slot. */
    private async FirstReport(): Promise<WaitObservation<HostReport>>
    {
        const D = DevHost
        const hosts = await this.seams.Hosts.ListHosts()
        const ready = hosts.find(host => host.LastReportAt !== null && host.FreeSlots >= 1)
        if (ready !== undefined)
        {
            return WaitObservation.Met(ready, ready.Machine)
        }
        return WaitObservation.NotYet<HostReport>(hosts.length === 0 ? D.NoHost : D.HostSeenPrefix + hosts[0]!.Machine + D.HostSeenSuffix)
    }
}

/** Random shared secrets (the internal API's), as hex. */
export class DevHostSecrets
{
    private static readonly Bytes = 32
    private static readonly HexEncoding = 'hex'
    private static readonly SealingAlgorithm = 'x25519'
    private static readonly Pkcs8 = 'pkcs8'
    private static readonly Pem = 'pem'

    public static Random(): string
    {
        return randomBytes(DevHostSecrets.Bytes).toString(DevHostSecrets.HexEncoding)
    }

    /** A fresh X25519 private key as PKCS#8 PEM (the console's host sealing key). */
    public static SealingKeyPem(): string
    {
        return generateKeyPairSync(DevHostSecrets.SealingAlgorithm).privateKey.export({ type: DevHostSecrets.Pkcs8, format: DevHostSecrets.Pem }) as string
    }
}

/** The running dev host: places hives on it and stops it, removing every cluster it created. */
export class DevHostHandle
{
    public static readonly PlacedBudgetMs = 30 * 60_000
    public static readonly PollMs = 5_000
    private static readonly HostedLevel = 'hosted'
    private static readonly HealthyHealth = 'healthy'
    private static readonly GoneHealth = 'gone'
    private static readonly PlacedCondition = 'the host agent to place the hive and the cabinet to report it Healthy'
    private static readonly RefreshedLine = '[dev-host] release catalogue refreshed'
    private static readonly RequestedLine = '[dev-host] Hosted placement requested; polling for Healthy'
    private static readonly NotYet = 'not yet'
    private static readonly StopFailedPrefix = 'dev host stop left problems: '
    private static readonly ProblemSeparator = '; '

    private readonly placedHives = new Set<string>()
    private readonly created: string[] = []
    private stopped = false

    public constructor(
        private readonly seams: DevHostSeams,
        private readonly waiter: Waiter,
        private readonly running: readonly IRunningService[],
        private readonly baseline: ReadonlySet<string>)
    {
    }

    /** The operator console's address. */
    public get OperatorBase(): string
    {
        return DevHostNames.OperatorBase
    }

    /**
     * Places a Hosted hive for `tenant` the way a customer does (the cabinet's `start-enrolment` at level `hosted`, the host
     * agent places it) and answers once the cabinet lists it Healthy, with its console's address. The kind cluster the
     * placement made is remembered, so Stop removes it.
     */
    public async PlaceHive(tenant: string): Promise<PlacedHive>
    {
        const H = DevHostHandle
        await this.seams.Releases.Refresh()
        console.log(H.RefreshedLine)
        const placement = await this.seams.Placement.StartHosted(tenant)
        console.log(H.RequestedLine)
        const cluster = DevHostNames.ClusterPrefix + placement
        let mapped = false
        try
        {
            const hiveId = await this.waiter.Until(H.PlacedCondition, async () =>
            {
                if (!mapped && (await this.seams.Kind.ListClusters()).includes(cluster))
                {
                    // The hive's pods dial the dev host's channel by a pod-reachable name; map it in the new cluster's CoreDNS.
                    // CoreDNS may not be ready the instant the cluster appears, so a failure just retries on the next poll.
                    try
                    {
                        await this.seams.Kind.MapHostToGateway(cluster, DevHostNames.PodReachableChannelHost)
                        mapped = true
                    }
                    catch
                    {
                        mapped = false
                    }
                }
                const hives = await this.seams.Placement.ListHives()
                const healthy = hives.find(hive => hive.Level === H.HostedLevel && hive.Health === H.HealthyHealth && !this.placedHives.has(hive.HiveId))
                return healthy === undefined ? WaitObservation.NotYet<string>(H.NotYet) : WaitObservation.Met(healthy.HiveId, healthy.HiveId)
            }, H.PlacedBudgetMs, H.PollMs)
            const consoleUrl = await this.seams.Placement.ConsoleUrlOf(placement)
            this.placedHives.add(hiveId)
            return { HiveId: hiveId, ConsoleUrl: consoleUrl, PlacementId: placement, KubeContext: DevHostNames.KubeContextPrefix + placement }
        }
        finally
        {
            await this.Remember(placement)
        }
    }

    /**
     * Stops the host agent, the front, the edge and the console (in that order), closes the customer path and the central login, then deletes
     * the kind clusters the placements created, and only those. A second call does nothing.
     */
    public async Stop(): Promise<void>
    {
        if (this.stopped)
        {
            return
        }
        this.stopped = true
        await DevHostHandle.StopAll(this.running, this.created, this.seams, this.seams.Placement)
    }

    /** Notes the placement's cluster when it was not there before Start (exact name; one that pre-existed is never ours). */
    private async Remember(placement: string): Promise<void>
    {
        const name = DevHostNames.ClusterPrefix + placement
        if (!this.baseline.has(name) && !this.created.includes(name) && (await this.seams.Kind.ListClusters()).includes(name))
        {
            this.created.push(name)
        }
    }

    /** Best effort, every step on its own; the problems are reported together. */
    public static async StopAll(running: readonly IRunningService[], clusters: readonly string[], seams: DevHostSeams, placement: IPlacementClient | undefined): Promise<void>
    {
        const H = DevHostHandle
        const problems: string[] = []
        const attempt = async (action: () => Promise<void>): Promise<void> =>
        {
            try
            {
                await action()
            }
            catch (error)
            {
                problems.push(error instanceof Error ? error.message : String(error))
            }
        }
        if (placement !== undefined)
        {
            await attempt(() => placement.Close())
        }
        for (const service of [...running].reverse())
        {
            await attempt(() => service.Stop())
        }
        await attempt(() => seams.CentralLogin.Close())
        for (const cluster of clusters)
        {
            await attempt(() => seams.Kind.DeleteCluster(cluster))
        }
        if (problems.length > 0)
        {
            throw new Error(H.StopFailedPrefix + problems.join(H.ProblemSeparator))
        }
    }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
{
    DevHost.Main(process.argv.slice(2), process.env).catch(error =>
    {
        console.error((error as Error).message)
        process.exitCode = 1
    })
}
