import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EngineConsolePage } from '../drivers/engine-console-page.js'
import { JourneyContext } from '../journey-context.js'
import { JourneyDependency } from '../journey-dependency.js'
import { JourneyPath } from '../journey-path.js'
import { JourneyKeys, JourneyLegName, JourneyState } from '../legs/journey-keys.js'
import { StaffSignInLeg } from '../legs/staff-sign-in-leg.js'
import type { IConsoleTrust } from '../live/console-trust.js'
import { CustomerCluster } from '../live/customer-cluster.js'
import { FixedEngineClusterSource, type IEngineClusterSource } from '../live/engine-secrets.js'
import { JourneyIdentity } from '../live/journey-identity.js'
import { ProcessResult, type IProcessRunner } from '../live/process-runner.js'
import { Waiter } from '../waiter.js'
import { FakeBrowser, FakeClock, TestEvidence } from './journey-fakes.js'

/** A clock whose sleeping is the environment provisioning: it calls `OnSleep` once per sleep. */
class ProvisioningClock extends FakeClock
{
    public OnSleep: () => void = () => undefined

    public override async Sleep(ms: number): Promise<void>
    {
        await super.Sleep(ms)
        this.OnSleep()
    }
}

const RunId = 'run-0001'
const Tenant = 'journey-run-0001-e'
const ConsoleHost = 'console-' + Tenant + '.localtest.me'
const IdpHost = 'idp-' + Tenant + '.localtest.me'
const ConsoleUrl = 'https://' + ConsoleHost + ':28443/'
const Environment = 'journey'
const OwnerEmail = 'owner@localtest.me'
const OwnerPassword = 'Initial-Owner-Password-0123456789'
const StaffEmail = 'staff@' + RunId + '.journey.pragmatic-lab.com'
const Seed = 's'.repeat(40)
const Collection = '/tenant-api/environments'
const GraphsRoute = '/tenant-api/environments/journey/graphs'
const GraphName = 'journey-graph'

/** kubectl, standing in: the engine's Owner Secret and development CA. */
class FakeKubectl implements IProcessRunner
{
    public async Run(_program: string, argv: readonly string[], _timeoutMs: number): Promise<ProcessResult>
    {
        if (argv.includes(CustomerCluster.OwnerSecret))
        {
            const data = { email: Buffer.from(OwnerEmail).toString('base64'), password: Buffer.from(OwnerPassword).toString('base64') }
            return new ProcessResult(0, JSON.stringify({ data }), '')
        }
        if (argv.includes(CustomerCluster.DevCaSecret))
        {
            return new ProcessResult(0, JSON.stringify({ data: { 'ca.crt': Buffer.from('PEM').toString('base64') } }), '')
        }
        return new ProcessResult(1, '', 'unexpected')
    }
}

class FakeTrust implements IConsoleTrust
{
    public readonly Ports: number[] = []

    public async Pins(hosts: readonly string[], port: number, _caPem: string): Promise<string[]>
    {
        this.Ports.push(port)
        return hosts.map(host => 'pin-' + host)
    }
}

/** The engine console behind the Owner's page: its sign-in and the tenant-api's environment collection. */
class StaffWorld
{
    public readonly Browser = new FakeBrowser()
    public readonly Owner = this.Browser.Console
    public readonly Evidence = new TestEvidence()
    public readonly Clock = new ProvisioningClock()
    public readonly Waiter = new Waiter(this.Clock, 1000)
    public readonly Cluster = new CustomerCluster(new FakeKubectl(), 'pragmatic-customer')
    public readonly Trust = new FakeTrust()
    public Source: IEngineClusterSource = new FixedEngineClusterSource(this.Cluster)
    public readonly Context: JourneyContext
    /** The environment `journey` is listed by the tenant-api. */
    public EnvListed = false
    /** It reports status running. */
    public EnvReady = false
    public EnvCreates = 0
    public CreateBody: unknown = undefined
    /** The graph `journey-graph` is listed by the tenant-api. */
    public GraphListed = false
    public GraphCreates = 0
    public GraphBody: unknown = undefined
    /** How many clock sleeps the environment takes to become running after its creation. */
    public ProvisionSleeps = 3
    public Provisioned = -1

    public constructor(public readonly Path: JourneyPath = JourneyPath.Enrolled)
    {
        this.Context = new JourneyContext(RunId, Path)
        this.Context.Set(JourneyKeys.ConsoleUrl, ConsoleUrl)
        this.Context.Set(JourneyKeys.ConsoleHost, ConsoleHost)
        this.Context.Set(JourneyKeys.IdpHost, IdpHost)
        this.Clock.OnSleep = () => this.Provision()
        this.WireOwner()
    }

    public Leg(): StaffSignInLeg
    {
        const dependency = this.Path === JourneyPath.Hosted ? JourneyDependency.HostedPlacement : JourneyDependency.CustomerCluster
        return new StaffSignInLeg(this.Browser, this.Source, this.Trust, this.Waiter, this.Evidence.Evidence, dependency)
    }

    private WireOwner(): void
    {
        const E = EngineConsolePage
        this.Owner.OnGoto.set(ConsoleUrl, () => this.Owner.Show(ConsoleUrl, [E.SignInButton, E.PasswordLabel], [[E.EmailSelector, 1], [E.PasswordSelector, 1]]))
        this.Owner.OnClick.set(E.SignInButton, () => this.Owner.Show(ConsoleUrl, [E.OverviewConnection]))
        this.Owner.RequestJson = (method, path, body) => this.TenantApi(method, path, body)
    }

    /** The tenant-api behind the Owner's page: the environment collection's list and create. */
    private async TenantApi(method: string, path: string, body?: unknown): Promise<unknown>
    {
        this.Owner.RequestJsonCalls.push({ Method: method, Path: path, Body: body })
        if (method === 'GET' && path === Collection)
        {
            return this.EnvListed ? [{ name: Environment, type: 'development', status: this.EnvReady ? 'running' : 'provisioning' }] : []
        }
        if (method === 'POST' && path === Collection)
        {
            this.EnvCreates++
            this.CreateBody = body
            this.EnvListed = true
            this.Provisioned = 0
        }
        if (method === 'GET' && path === GraphsRoute)
        {
            return this.GraphListed ? [{ name: GraphName, description: '', packageCount: 0 }] : []
        }
        if (method === 'POST' && path === GraphsRoute)
        {
            this.GraphCreates++
            this.GraphBody = body
            this.GraphListed = true
        }
        return null
    }

    /** One look of the clock while the environment provisions. */
    private Provision(): void
    {
        if (this.Provisioned < 0 || this.EnvReady)
        {
            return
        }
        this.Provisioned++
        if (this.Provisioned >= this.ProvisionSleeps)
        {
            this.EnvReady = true
        }
    }
}

describe('StaffSignInLeg', () =>
{
    it('the Owner signs in, creates the Development environment through the tenant-api and waits until it runs', async () =>
    {
        const w = new StaffWorld()
        await w.Leg().Run(w.Context)
        const E = EngineConsolePage
        // The Owner signed in with the engine's initial sign-in (no password change is asked for it).
        assert.ok(w.Owner.Calls.includes('fill ' + E.PasswordSelector + '#0 ' + OwnerPassword))
        assert.ok(w.Owner.Calls.includes('click ' + E.SignInButton + ' near ' + E.PasswordLabel))
        assert.equal(w.EnvCreates, 1)
        assert.deepEqual(w.CreateBody, { name: Environment, template: 'dev-blank', type: 'development' })
        assert.ok(w.EnvReady)
        assert.equal(w.GraphCreates, 1)
        assert.deepEqual(w.GraphBody, { name: GraphName })
        const calls = w.Owner.RequestJsonCalls
        const graphPost = calls.findIndex(c => c.Method === 'POST' && c.Path === GraphsRoute)
        const lastEnvGet = calls.map(c => c.Method + ' ' + c.Path).lastIndexOf('GET ' + Collection)
        assert.ok(graphPost > lastEnvGet)
        assert.equal(w.Context.Get(JourneyKeys.Environment), Environment)
        assert.equal(w.Context.Get(JourneyKeys.EnvironmentState), JourneyState.EnvironmentReady)
        // No staff account or grant is made: the maker deploying is the Owner.
        assert.ok(!w.Owner.RequestJsonCalls.some(c => c.Path.includes('/admin/')))
        assert.equal(w.Context.Get(JourneyKeys.StaffEmail), undefined)
        assert.equal(w.Context.Get(JourneyKeys.StaffState), undefined)
        const steps = w.Evidence.Sink.Lines.join('\n')
        assert.match(steps, /development/i)
        assert.ok(!steps.includes(OwnerPassword))
        w.Evidence.Folder.Dispose()
    })

    it('records the environment before creating it, and waits until it is running', async () =>
    {
        const w = new StaffWorld()
        w.ProvisionSleeps = 5
        const seen: Array<string | undefined> = []
        const original = w.Owner.RequestJson
        w.Owner.RequestJson = async (method, path, body) =>
        {
            if (method === 'POST' && path === Collection)
            {
                seen.push(w.Context.Get(JourneyKeys.Environment))
            }
            return original(method, path, body)
        }
        await w.Leg().Run(w.Context)
        assert.deepEqual(seen, [Environment])
        assert.ok(w.Clock.Slept >= 5000)
        w.Evidence.Folder.Dispose()
    })

    it('resumes: an environment already running is not created again', async () =>
    {
        const w = new StaffWorld()
        w.EnvListed = true
        w.EnvReady = true
        await w.Leg().Run(w.Context)
        assert.equal(w.EnvCreates, 0)
        assert.equal(w.GraphCreates, 1)
        assert.equal(w.Context.Get(JourneyKeys.EnvironmentState), JourneyState.EnvironmentReady)
        w.Evidence.Folder.Dispose()
    })

    it('resumes: a graph already listed is not created again', async () =>
    {
        const w = new StaffWorld()
        w.EnvListed = true
        w.EnvReady = true
        w.GraphListed = true
        await w.Leg().Run(w.Context)
        assert.equal(w.GraphCreates, 0)
        assert.ok(w.Evidence.Sink.Lines.some(line => line.includes('the graph already exists')))
        w.Evidence.Folder.Dispose()
    })

    it('resumes: an environment listed but still provisioning is waited for, not created again', async () =>
    {
        const w = new StaffWorld()
        w.EnvListed = true
        w.Provisioned = 0
        await w.Leg().Run(w.Context)
        assert.equal(w.EnvCreates, 0)
        assert.ok(w.EnvReady)
        w.Evidence.Folder.Dispose()
    })

    it('fails when the environment never runs', async () =>
    {
        const w = new StaffWorld()
        w.ProvisionSleeps = Number.MAX_SAFE_INTEGER
        await assert.rejects(() => w.Leg().Run(w.Context), /timed out/)
        assert.equal(w.Context.Get(JourneyKeys.Environment), Environment)
        assert.notEqual(w.Context.Get(JourneyKeys.EnvironmentState), JourneyState.EnvironmentReady)
        w.Evidence.Folder.Dispose()
    })

    it('records the console landing when the tenant-api fails', async () =>
    {
        const w = new StaffWorld()
        w.Owner.RequestJson = async () =>
        {
            throw new Error('HTTP 500 boom')
        }
        await assert.rejects(() => w.Leg().Run(w.Context), /boom/)
        assert.equal(w.Context.Get(JourneyKeys.Environment), Environment)
        assert.ok(w.Evidence.Sink.Lines.some(line => line.includes('landing url: ')))
        w.Evidence.Folder.Dispose()
    })

    it('records the console landing (url and body text) when the owner sign-in times out', async () =>
    {
        const w = new StaffWorld()
        w.Owner.OnClick.set(EngineConsolePage.SignInButton, () => undefined)
        await assert.rejects(() => w.Leg().Run(w.Context), /timed out/)
        const lines = w.Evidence.Sink.Lines
        assert.ok(lines.some(line => line.includes('landing url: ') && line.includes(ConsoleUrl)))
        assert.ok(lines.some(line => line.includes('landing body text: ') && line.includes(EngineConsolePage.SignInButton)))
        w.Evidence.Folder.Dispose()
    })

    it('declares the path\'s dependencies', () =>
    {
        const D = JourneyDependency
        const enrolled = new StaffWorld(JourneyPath.Enrolled)
        const hosted = new StaffWorld(JourneyPath.Hosted)
        assert.equal(enrolled.Leg().Name, JourneyLegName.StaffSignIn)
        assert.deepEqual(enrolled.Leg().Dependencies, [D.EntitlementDelivery, D.CustomerCluster, D.TenantRealm])
        assert.deepEqual(hosted.Leg().Dependencies, [D.EntitlementDelivery, D.HostedPlacement, D.TenantRealm])
        enrolled.Evidence.Folder.Dispose()
        hosted.Evidence.Folder.Dispose()
    })

    it('Clean disables nothing and reaches no console: the environment goes with the hive', async () =>
    {
        const w = new StaffWorld()
        w.Context.Set(JourneyKeys.Environment, Environment)
        await w.Leg().Clean(w.Context)
        assert.equal(w.Owner.Calls.length, 0)
        assert.equal(w.Owner.RequestJsonCalls.length, 0)
        assert.equal(w.Evidence.Sink.Lines.length, 1)
        w.Evidence.Folder.Dispose()
    })
})

describe('JourneyIdentity.StaffPassword', () =>
{
    it('derives a stable, seed-bound password in the customer password shape, apart from it', () =>
    {
        const a = new JourneyIdentity(JourneyPath.Enrolled, 'pragmatic-lab.com', Seed)
        const b = new JourneyIdentity(JourneyPath.Enrolled, 'pragmatic-lab.com', Seed)
        const other = new JourneyIdentity(JourneyPath.Enrolled, 'pragmatic-lab.com', 'y'.repeat(40))
        assert.equal(a.StaffPassword(StaffEmail), b.StaffPassword(StaffEmail))
        assert.notEqual(a.StaffPassword(StaffEmail), other.StaffPassword(StaffEmail))
        assert.notEqual(a.StaffPassword(StaffEmail), a.StaffPassword('staff@other.journey.pragmatic-lab.com'))
        assert.notEqual(a.StaffPassword(a.Email), a.Password)
        assert.match(a.StaffPassword(StaffEmail), /^[A-Za-z0-9_-]{24}aA1!$/)
    })
})
