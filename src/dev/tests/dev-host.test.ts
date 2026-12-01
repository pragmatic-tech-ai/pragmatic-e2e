import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DevHost, DevHostNames, DevHostReadyKind, DevHostServices, type CentralLoginEndpoint, type DevHostOptions, type ICentralLogin, type IReleaseCatalogue, type DevHostSeams, type DevHostServiceSpec, type HiveView, type HostReport, type IDevHostRuntime, type IHostAgentClient, type IKindRunner, type IPlacementClient, type IRunningService, type TlsMaterial } from '../dev-host.js'
import { RepositoryRoots } from '../../stack/repository-roots.js'
import { Waiter, type IJourneyClock } from '../../journey/waiter.js'

/** A clock the waiter sleeps on without waiting: Sleep moves Now forward. */
class FakeClock implements IJourneyClock
{
    public Sleeps = 0
    private now = 0

    public Now(): number
    {
        return this.now
    }

    public async Sleep(ms: number): Promise<void>
    {
        this.Sleeps += 1
        this.now += ms
    }
}

/** The host API: each ListHosts answers the next row set (the last one repeats), every call is logged. */
class FakeHostAgentClient implements IHostAgentClient
{
    public ListCalls = 0

    public constructor(private readonly events: string[], private readonly answers: readonly (readonly HostReport[])[])
    {
    }

    public async IssueEnrolmentCode(): Promise<string>
    {
        this.events.push(DevHostFx.IssueEvent)
        return DevHostFx.Code
    }

    public async ListHosts(): Promise<readonly HostReport[]>
    {
        const answer = this.answers[Math.min(this.ListCalls, this.answers.length - 1)] as readonly HostReport[]
        this.ListCalls += 1
        this.events.push(DevHostFx.ListEvent)
        return answer
    }
}

class FakeKind implements IKindRunner
{
    public readonly Deleted: string[] = []
    public readonly Mapped: Array<{ cluster: string; hostname: string }> = []

    public constructor(public Clusters: string[])
    {
    }

    public async ListClusters(): Promise<readonly string[]>
    {
        return [...this.Clusters]
    }

    public async DeleteCluster(name: string): Promise<void>
    {
        this.Deleted.push(name)
        this.Clusters = this.Clusters.filter(cluster => cluster !== name)
    }

    public async MapHostToGateway(cluster: string, hostname: string): Promise<void>
    {
        this.Mapped.push({ cluster, hostname })
    }
}

/** The customer path: ListHives answers the next view set (the last repeats); a started placement makes its cluster appear. */
class FakePlacementClient implements IPlacementClient
{
    public ListCalls = 0
    public Started: string[] = []
    public Closed = 0

    public constructor(private readonly events: string[], private readonly kind: FakeKind, private readonly answers: readonly (readonly HiveView[])[])
    {
    }

    public async StartHosted(tenant: string): Promise<string>
    {
        this.Started.push(tenant)
        this.events.push(DevHostFx.StartEvent)
        this.kind.Clusters.push(DevHostFx.ClusterPrefix + DevHostFx.Placement)
        return DevHostFx.Placement
    }

    public async ListHives(): Promise<readonly HiveView[]>
    {
        const answer = this.answers[Math.min(this.ListCalls, this.answers.length - 1)] as readonly HiveView[]
        this.ListCalls += 1
        this.events.push(DevHostFx.HivesEvent)
        return answer
    }

    public async ConsoleUrlOf(placementId: string): Promise<string>
    {
        this.events.push(DevHostFx.ConsoleEvent)
        return DevHostFx.ConsoleUrl + placementId
    }

    public async Close(): Promise<void>
    {
        this.Closed += 1
        this.events.push(DevHostFx.CloseEvent)
    }
}

class FakeCentralLogin implements ICentralLogin
{
    public Closed = 0

    public constructor(private readonly events: string[])
    {
    }

    public async Start(): Promise<CentralLoginEndpoint>
    {
        this.events.push(DevHostFx.CentralStartEvent)
        return { Issuer: DevHostNames.CentralIssuer, Audience: DevHostNames.CentralAudience, CaFile: DevHostFx.CentralCa }
    }

    public async Close(): Promise<void>
    {
        this.Closed += 1
        this.events.push(DevHostFx.CentralCloseEvent)
    }
}

class FakeRuntime implements IDevHostRuntime
{
    public readonly Specs: DevHostServiceSpec[] = []
    public readonly Secrets = new Map<string, string>()

    public constructor(private readonly events: string[])
    {
    }

    public async Launch(spec: DevHostServiceSpec): Promise<IRunningService>
    {
        this.Specs.push(spec)
        this.events.push(DevHostFx.LaunchPrefix + spec.Name)
        return { Name: spec.Name, Stop: async () => { this.events.push(DevHostFx.StopPrefix + spec.Name) } }
    }

    public WriteSecretFile(name: string, content: string): string
    {
        this.Secrets.set(name, content)
        this.events.push(DevHostFx.WritePrefix + name)
        return join(DevHostFx.StackDir, name)
    }

    public EnsureTlsMaterial(name: string, hosts: readonly string[]): TlsMaterial
    {
        this.events.push(DevHostFx.TlsPrefix + name + ' ' + hosts.join(','))
        return { CertFile: join(DevHostFx.StackDir, name, 'c.crt'), KeyFile: join(DevHostFx.StackDir, name, 'c.key'), CaFile: join(DevHostFx.StackDir, name, 'ca.crt') }
    }
}

/** The release catalogue: Refresh logs an event; a given failure makes it reject (a refused refresh). */
class FakeReleaseCatalogue implements IReleaseCatalogue
{
    public Refreshes = 0

    public constructor(private readonly events: string[], private readonly failure?: Error)
    {
    }

    public async Refresh(): Promise<void>
    {
        this.Refreshes += 1
        this.events.push(DevHostFx.RefreshEvent)
        if (this.failure !== undefined)
        {
            throw this.failure
        }
    }
}

class DevHostFx
{
    public static readonly StackDir = join(RepositoryRoots.OwnRoot, 'stack-dir-for-test')
    public static readonly Code = 'one-time-host-code'
    public static readonly Placement = 'plc9'
    public static readonly HiveId = 'hv1abc'
    public static readonly ClusterPrefix = 'pragmatic-hosted-'
    public static readonly ConsoleUrl = 'https://console.example:28444/?placement='
    public static readonly IssueEvent = 'issue-code'
    public static readonly ListEvent = 'list-hosts'
    public static readonly StartEvent = 'start-hosted'
    public static readonly HivesEvent = 'list-hives'
    public static readonly ConsoleEvent = 'console-url'
    public static readonly CloseEvent = 'close-placement'
    public static readonly CentralStartEvent = 'central-start'
    public static readonly CentralCloseEvent = 'central-close'
    public static readonly RefreshEvent = 'refresh-catalogue'
    public static readonly CentralCa = join(DevHostFx.StackDir, 'central-login-tls', 'ca.crt')
    public static readonly LaunchPrefix = 'launch '
    public static readonly StopPrefix = 'stop '
    public static readonly WritePrefix = 'write '
    public static readonly TlsPrefix = 'tls '
    public static readonly Customer = 'pragmatic-customer'
    public static readonly Pending: HiveView = { HiveId: DevHostFx.HiveId, Level: 'hosted', Health: 'pending' }
    public static readonly Healthy: HiveView = { HiveId: DevHostFx.HiveId, Level: 'hosted', Health: 'healthy' }
    public static readonly NoReport: HostReport = { Id: 'h1', Machine: 'dev-host', LastReportAt: null, FreeSlots: 0, Health: null }
    public static readonly Reported: HostReport = { Id: 'h1', Machine: 'dev-host', LastReportAt: '2026-12-01T10:00:00Z', FreeSlots: 1, Health: 'healthy' }

    public static readonly Options: DevHostOptions = {
        StackDir: DevHostFx.StackDir,
        DataRoot: join(DevHostFx.StackDir, 'data'),
        DatabaseUrlFile: join(DevHostFx.StackDir, 'postgres-url'),
        OperatorEmail: 'op@t.io',
        OperatorPasswordFile: join(DevHostFx.StackDir, 'operator-password'),
        ConsoleEnv: {},
        CustomerClientId: 'e2e-client',
        CustomerAdminSubject: 'e2e-customer-admin',
        CustomerAdminEmail: 'admin@e2e.test',
    }

    private static RootsFolder: string | undefined

    public readonly Events: string[] = []
    public readonly Clock = new FakeClock()
    public readonly Kind: FakeKind
    public readonly Runtime: FakeRuntime
    public readonly Hosts: FakeHostAgentClient
    public readonly Placement: FakePlacementClient
    public readonly Central: FakeCentralLogin
    public readonly Releases: FakeReleaseCatalogue

    public constructor(hostAnswers: readonly (readonly HostReport[])[], hiveAnswers: readonly (readonly HiveView[])[], clusters: string[] = [DevHostFx.Customer], releaseFailure?: Error)
    {
        this.Kind = new FakeKind(clusters)
        this.Runtime = new FakeRuntime(this.Events)
        this.Hosts = new FakeHostAgentClient(this.Events, hostAnswers)
        this.Placement = new FakePlacementClient(this.Events, this.Kind, hiveAnswers)
        this.Central = new FakeCentralLogin(this.Events)
        this.Releases = new FakeReleaseCatalogue(this.Events, releaseFailure)
    }

    public Seams(): DevHostSeams
    {
        return { Hosts: this.Hosts, Kind: this.Kind, Placement: this.Placement, Runtime: this.Runtime, CentralLogin: this.Central, Releases: this.Releases }
    }

    public Host(): DevHost
    {
        return new DevHost(this.Seams(), DevHostFx.Options, new Waiter(this.Clock, 1_000), DevHostFx.Roots())
    }

    /** Roots over a temporary folder holding the three repositories the stack starts services from (empty folders: nothing is run). */
    public static Roots(): RepositoryRoots
    {
        if (DevHostFx.RootsFolder === undefined)
        {
            DevHostFx.RootsFolder = mkdtempSync(join(tmpdir(), 'dev-host-roots-'))
            for (const repo of ['pragmatic-platform-admin', 'pragmatic-platform-edge', 'pragmatic-host-agent'])
            {
                mkdirSync(join(DevHostFx.RootsFolder, repo))
            }
        }
        return new RepositoryRoots(DevHostFx.RootsFolder)
    }

    public static Cleanup(): void
    {
        if (DevHostFx.RootsFolder !== undefined)
        {
            rmSync(DevHostFx.RootsFolder, { recursive: true, force: true })
        }
    }
}

after(() => DevHostFx.Cleanup())

describe('DevHost.Start', () =>
{
    it('dev host waits for the host agent\'s first report', async () =>
    {
        const fx = new DevHostFx([[], [DevHostFx.NoReport], [DevHostFx.NoReport], [DevHostFx.Reported]], [])
        const handle = await fx.Host().Start()
        assert.ok(handle !== undefined)
        assert.equal(fx.Hosts.ListCalls, 4, 'polled until a report with a free slot arrived, no further')
        assert.equal(fx.Clock.Sleeps, 3)
        const launches = fx.Events.filter(event => event.startsWith(DevHostFx.LaunchPrefix))
        assert.deepEqual(launches, ['launch control-plane', 'launch edge', 'launch tls-front', 'launch host-agent'])
        assert.ok(fx.Events.indexOf(DevHostFx.CentralStartEvent) < fx.Events.indexOf('launch control-plane'), 'the central login is up before the console that verifies its tokens')
        const agent = fx.Events.indexOf('launch host-agent')
        assert.ok(fx.Events.indexOf(DevHostFx.IssueEvent) < fx.Events.indexOf('write host-enrolment-code'))
        assert.ok(fx.Events.indexOf('write host-enrolment-code') < agent, 'the code file exists before the agent starts')
        assert.ok(agent < fx.Events.indexOf(DevHostFx.ListEvent), 'the agent runs before any wait for its report')
        assert.equal(fx.Runtime.Secrets.get('host-enrolment-code'), DevHostFx.Code)
    })

    it('starts the console on the Hosted infra target and configures the agent with an https channel, the code in a file', async () =>
    {
        const fx = new DevHostFx([[DevHostFx.Reported]], [])
        await fx.Host().Start()
        const console = fx.Runtime.Specs.find(spec => spec.Name === 'control-plane') as DevHostServiceSpec
        assert.equal(console.Env.PRAGMATIC_ADMIN_INFRA_TARGET, 'hosted')
        assert.equal(console.Env.PRAGMATIC_CONTROL_PLANE_ROLE, 'admin')
        assert.equal(console.Env.INFRA_TARGET, undefined)
        assert.equal(console.Ready.Kind, DevHostReadyKind.Http)
        const agent = fx.Runtime.Specs.find(spec => spec.Name === 'host-agent') as DevHostServiceSpec
        assert.match(String(agent.Env.PRAGMATIC_HOST_CHANNEL_URL), /^https:\/\//)
        assert.equal(agent.Env.PRAGMATIC_HOST_ENROLMENT_CODE_FILE, join(DevHostFx.StackDir, 'host-enrolment-code'))
        assert.equal(agent.Env.NODE_EXTRA_CA_CERTS, join(DevHostFx.StackDir, 'channel-tls', 'ca.crt'))
        assert.ok(!JSON.stringify(agent.Env).includes(DevHostFx.Code), 'the code travels in its file, never in the environment')
    })

    it('configures the console with the LOCAL central login (issuer, audience, CA) and the customer API link, never a platform address', async () =>
    {
        const fx = new DevHostFx([[DevHostFx.Reported]], [])
        await fx.Host().Start()
        const env = (fx.Runtime.Specs.find(spec => spec.Name === 'control-plane') as DevHostServiceSpec).Env
        assert.equal(env.PRAGMATIC_ADMIN_CENTRAL_ISSUER, 'https://localhost:7004/realms/central')
        assert.equal(env.PRAGMATIC_ADMIN_CENTRAL_AUDIENCE, 'pragmatic-cabinet')
        assert.equal(env.PRAGMATIC_ADMIN_OIDC_CA_BUNDLE, DevHostFx.CentralCa)
        assert.equal(env.PRAGMATIC_ADMIN_CUSTOMER_API_SECRET_FILE, join(DevHostFx.StackDir, 'customer-api-secret'))
        assert.ok(fx.Runtime.Secrets.has('customer-api-secret'))
        assert.equal(env.PRAGMATIC_ADMIN_SEALING_KEY_FILE, join(DevHostFx.StackDir, 'platform-sealing-key'))
        assert.match(String(fx.Runtime.Secrets.get('platform-sealing-key')), /^-----BEGIN PRIVATE KEY-----/, 'an X25519 PKCS#8 key, so hosts can enrol')
        assert.equal(env.PRAGMATIC_AGENT_CHANNEL_URL, 'https://host.docker.internal:7003', 'the advertised https channel (pod- and host-reachable) turns the signed agent exchange on')
        const settings = fx.Runtime.Specs.flatMap(spec => Object.entries(spec.Env).filter(([name]) => name.startsWith('PRAGMATIC_ADMIN_CENTRAL') || name.startsWith('PRAGMATIC_HOST_') || name === 'PRAGMATIC_EDGE_ADMIN_URL'))
        assert.ok(settings.length > 0)
        assert.ok(settings.every(([, value]) => !String(value).includes('pragmatic-tech.ai')), 'no setting the stack makes names a platform host')
    })

    it('gives up naming the first capacity report when the host agent never reports', async () =>
    {
        const fx = new DevHostFx([[DevHostFx.NoReport]], [])
        await assert.rejects(fx.Host().Start(), /first capacity report/)
    })
})

describe('DevHostHandle.PlaceHive', () =>
{
    it('PlaceHive answers once the hive reports healthy', async () =>
    {
        const fx = new DevHostFx([[DevHostFx.Reported]], [[], [DevHostFx.Pending], [DevHostFx.Pending], [DevHostFx.Healthy]])
        const handle = await fx.Host().Start()
        const placed = await handle.PlaceHive('acme')
        assert.deepEqual(fx.Placement.Started, ['acme'])
        assert.equal(fx.Placement.ListCalls, 4, 'polled the cabinet until Healthy')
        assert.equal(placed.HiveId, DevHostFx.HiveId)
        assert.equal(placed.ConsoleUrl, DevHostFx.ConsoleUrl + DevHostFx.Placement)
        const afterStart = fx.Events.slice(fx.Events.indexOf(DevHostFx.StartEvent))
        assert.ok(afterStart.indexOf(DevHostFx.ConsoleEvent) > afterStart.lastIndexOf(DevHostFx.HivesEvent), 'the console is looked up only once the hive is Healthy')
        assert.equal(afterStart.filter(event => event === DevHostFx.ConsoleEvent).length, 1)
    })

    it('does not answer while the hive is only pending, and refuses at the deadline', async () =>
    {
        const fx = new DevHostFx([[DevHostFx.Reported]], [[DevHostFx.Pending]])
        const handle = await fx.Host().Start()
        await assert.rejects(handle.PlaceHive('acme'), /Healthy/)
        assert.ok(!fx.Events.includes(DevHostFx.ConsoleEvent))
    })

    it('refreshes the release catalogue before requesting the placement', async () =>
    {
        const fx = new DevHostFx([[DevHostFx.Reported]], [[], [DevHostFx.Pending], [DevHostFx.Healthy]])
        const handle = await fx.Host().Start()
        await handle.PlaceHive('acme')
        assert.equal(fx.Releases.Refreshes, 1)
        assert.ok(fx.Events.indexOf(DevHostFx.RefreshEvent) < fx.Events.indexOf(DevHostFx.StartEvent), 'the catalogue is refreshed before the placement is requested (the scheduler offers no release otherwise)')
    })

    it('maps the pod-reachable channel host in the placement cluster once it appears', async () =>
    {
        const fx = new DevHostFx([[DevHostFx.Reported]], [[], [DevHostFx.Pending], [DevHostFx.Healthy]])
        const handle = await fx.Host().Start()
        await handle.PlaceHive('acme')
        assert.deepEqual(fx.Kind.Mapped, [{ cluster: DevHostFx.ClusterPrefix + DevHostFx.Placement, hostname: DevHostNames.PodReachableChannelHost }], 'mapped exactly once, for the placement cluster')
    })

    it('fails, naming the catalogue, when the refresh is refused, and requests no placement', async () =>
    {
        const fx = new DevHostFx([[DevHostFx.Reported]], [[DevHostFx.Healthy]], [DevHostFx.Customer], new Error('the dev host could not refresh its release catalogue'))
        const handle = await fx.Host().Start()
        await assert.rejects(handle.PlaceHive('acme'), /could not refresh its release catalogue/)
        assert.deepEqual(fx.Placement.Started, [], 'no placement is requested when the catalogue offers no release')
    })
})

describe('DevHostHandle.Stop', () =>
{
    it('Stop removes every cluster it created', async () =>
    {
        const fx = new DevHostFx([[DevHostFx.Reported]], [[DevHostFx.Healthy]], [DevHostFx.Customer, 'kind-other'])
        const handle = await fx.Host().Start()
        await handle.PlaceHive('acme')
        assert.deepEqual(fx.Kind.Clusters, [DevHostFx.Customer, 'kind-other', DevHostFx.ClusterPrefix + DevHostFx.Placement])
        await handle.Stop()
        assert.deepEqual(fx.Kind.Deleted, [DevHostFx.ClusterPrefix + DevHostFx.Placement], 'exactly the cluster the placement made; the customer cluster and the others stay')
        assert.deepEqual(fx.Kind.Clusters, [DevHostFx.Customer, 'kind-other'])
        assert.equal(fx.Placement.Closed, 1)
        const stops = fx.Events.filter(event => event.startsWith(DevHostFx.StopPrefix))
        assert.deepEqual(stops, ['stop host-agent', 'stop tls-front', 'stop edge', 'stop control-plane'], 'the agent first, the console last')
        assert.equal(fx.Central.Closed, 1, 'the local central login goes with the host')
    })

    it('deletes nothing when no hive was placed, and a second Stop is a no-op', async () =>
    {
        const fx = new DevHostFx([[DevHostFx.Reported]], [], [DevHostFx.Customer])
        const handle = await fx.Host().Start()
        await handle.Stop()
        await handle.Stop()
        assert.deepEqual(fx.Kind.Deleted, [])
        assert.equal(fx.Events.filter(event => event === 'stop host-agent').length, 1)
    })

    it('never deletes a cluster that existed before Start, even one named like a placement', async () =>
    {
        const preexisting = DevHostFx.ClusterPrefix + DevHostFx.Placement
        const fx = new DevHostFx([[DevHostFx.Reported]], [[DevHostFx.Healthy]], [DevHostFx.Customer, preexisting])
        const handle = await fx.Host().Start()
        await handle.PlaceHive('acme')
        await handle.Stop()
        assert.deepEqual(fx.Kind.Deleted, [])
    })
})

describe('DevHostServices', () =>
{
    it('refuses to build a service whose repository is not checked out, naming it', () =>
    {
        const services = new DevHostServices(new RepositoryRoots(join(RepositoryRoots.OwnRoot, 'no-such-folder')), DevHostFx.Options)
        const central = { Issuer: DevHostNames.CentralIssuer, Audience: DevHostNames.CentralAudience, CaFile: DevHostFx.CentralCa }
        assert.throws(() => services.Console({}, join(DevHostFx.StackDir, 'secret'), join(DevHostFx.StackDir, 'customer'), central, join(DevHostFx.StackDir, 'sealing')), /pragmatic-platform-admin/)
    })
})
