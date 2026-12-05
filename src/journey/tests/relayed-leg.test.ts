import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:tls'
import type { AddressInfo } from 'node:net'
import { CabinetHivesPage } from '../drivers/cabinet-hives-page.js'
import { CabinetPage } from '../drivers/cabinet-page.js'
import { CentralLoginPage } from '../drivers/central-login-page.js'
import { CustomerSession } from '../drivers/customer-session.js'
import { EngineConsolePage } from '../drivers/engine-console-page.js'
import { JourneyContext } from '../journey-context.js'
import { JourneyPath, JourneyPaths } from '../journey-path.js'
import { JourneyKeys, JourneyState } from '../legs/journey-keys.js'
import { RelayedInstallAndEnrolLeg } from '../legs/relayed-install-and-enrol-leg.js'
import { RelayedProofLeg } from '../legs/relayed-proof-leg.js'
import { ConsoleTrust, type IConsoleTrust } from '../live/console-trust.js'
import { CustomerCluster } from '../live/customer-cluster.js'
import { EngineInstallCommand } from '../live/engine-install-command.js'
import { RenderedEngineInstall } from '../live/rendered-engine-install.js'
import { JourneyIdentity } from '../live/journey-identity.js'
import { ProcessResult, type IProcessRunner } from '../live/process-runner.js'
import { RelayedConsoleTrust } from '../live/relayed-console-trust.js'
import { RelayedHive } from '../live/relayed-hive.js'
import type { IRelayedNetwork } from '../live/relayed-network.js'
import { LegAbort, Waiter, WaitTimeoutError } from '../waiter.js'
import { FakeBrowser, FakeClock, TestEvidence } from './journey-fakes.js'

const Cabinet = 'https://cabinet.example'
const RunId = '20261129t1200-ab12'
const Tenant = 'journey-' + RunId + '-r'
const Label = RelayedHive.LabelFor(RunId, Tenant)
const Host = Label + '.hives.pragmatic-tech.ai'
const IdpHost = Label + '-idp.hives.pragmatic-tech.ai'
const Url = 'https://' + Host + '/'
const Hive = 'hvabcdefghij'
const Code = 'pe1-ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const Version = '0.1.0-early.26'
const Frontdoor = '203.0.113.7'
const Fixture = (name: string): string => readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8')

describe('RelayedHive', () =>
{
    it('derives the label from the tenant id and a digest of the run id, deterministically, as one DNS label', () =>
    {
        assert.equal(Label, RelayedHive.LabelFor(RunId, Tenant))
        assert.match(Label, /^journey-20261129t1200-ab12-r-[0-9a-f]{4}$/)
        assert.notEqual(Label, RelayedHive.LabelFor('20261129t1300-cd34', Tenant))
        assert.equal(RelayedHive.HostFor(Label), Label + '.hives.pragmatic-tech.ai')
        assert.equal(RelayedHive.IdpHostFor(Label), Label + '-idp.hives.pragmatic-tech.ai')
        assert.equal(RelayedHive.UrlFor(Label), 'https://' + Label + '.hives.pragmatic-tech.ai/')
        assert.ok(IdpHost.split('.')[0].length <= 63)
    })

    it('refuses a label that is not one DNS label or leaves no room for -idp', () =>
    {
        assert.throws(() => RelayedHive.LabelFor(RunId, 'Journey_Upper'), /not one DNS label/)
        assert.throws(() => RelayedHive.LabelFor(RunId, 'a'.repeat(58)), /not one DNS label/)
    })
})

describe('JourneyPaths (relayed)', () =>
{
    it('names the relayed path, which a bare run does not include', () =>
    {
        assert.deepEqual(JourneyPaths.Parse('relayed'), [JourneyPath.Relayed])
        assert.ok(JourneyPaths.All.includes(JourneyPath.Relayed))
        assert.ok(!JourneyPaths.Default.includes(JourneyPath.Relayed))
    })
})

/** The command the platform renders for the relayed-subdomain pick, as the cabinet shows it (one text per wrapped line). */
class RenderedRelayed
{
    public static readonly Lines: readonly string[] = [
        'helm install pragmatic-engine oci://ghcr.io/pragmatic-tech-ai/charts/pragmatic-engine --version ' + Version,
        '--namespace pragmatic-system --create-namespace --set level=connected --set hosted=false --set tenant.id=' + Tenant,
        '--set console.host=' + Host + ' --set console.address=relayed-hive-subdomain --set tls.mode=self-signed',
    ]
    public static readonly Text = RenderedRelayed.Lines.join(' ')
}

describe('RenderedEngineInstall', () =>
{
    it('installs the platform-rendered relayed command as rendered, adding only the test-only staging ACME overlay', () =>
    {
        const install = RenderedEngineInstall.Parse(RenderedRelayed.Text, Tenant)
        assert.equal(install.Version, Version)
        assert.equal(install.Setting('console.host'), Host)
        assert.deepEqual(install.Argv('kind-pragmatic-customer', RelayedHive.StagingAcmeDirectory), [
            '--kube-context', 'kind-pragmatic-customer', 'install', 'pragmatic-engine', 'oci://ghcr.io/pragmatic-tech-ai/charts/pragmatic-engine', '--version', Version,
            '--namespace', 'pragmatic-system', '--create-namespace',
            '--set', 'level=connected',
            '--set', 'hosted=false',
            '--set', 'tenant.id=' + Tenant,
            '--set', 'console.host=' + Host,
            '--set', 'console.address=relayed-hive-subdomain',
            '--set', 'tls.mode=self-signed',
            '--set', 'agent.acmeDirectory=https://acme-staging-v02.api.letsencrypt.org/directory',
            '--wait', '--timeout', '7m',
        ])
    })

    it('refuses a command that is not the engine chart, names another tenant, carries an unsafe token or an unknown flag', () =>
    {
        assert.throws(() => RenderedEngineInstall.Parse('helm install other oci://example/chart --version ' + Version, Tenant), /does not name the engine chart/)
        assert.throws(() => RenderedEngineInstall.Parse(RenderedRelayed.Text, 'another-tenant'), /another tenant/)
        assert.throws(() => RenderedEngineInstall.Parse(RenderedRelayed.Text + ' ; rm -rf /', Tenant), /unsafe/)
        assert.throws(() => RenderedEngineInstall.Parse(RenderedRelayed.Text + ' --post-renderer evil', Tenant), /unknown/)
        assert.throws(() => RenderedEngineInstall.Parse('', Tenant), /does not name the engine chart/)
    })

    it('requires exactly the six relayed settings with their values: any other key, a missing key or a wrong value is refused', () =>
    {
        assert.throws(() => RenderedEngineInstall.Parse(RenderedRelayed.Text + ' --set tls.secretName=YOUR-TLS-SECRET', Tenant), /sets a key the relayed command does not/)
        assert.throws(() => RenderedEngineInstall.Parse(RenderedRelayed.Text + ' --set acme.directory=https://x.example/dir', Tenant), /sets a key the relayed command does not/)
        assert.throws(() => RenderedEngineInstall.Parse(RenderedRelayed.Text + ' --set console.port=28443', Tenant), /sets a key the relayed command does not/)
        assert.throws(() => RenderedEngineInstall.Parse(RenderedRelayed.Text.replace(' --set hosted=false', ''), Tenant), /has no setting hosted/)
        assert.throws(() => RenderedEngineInstall.Parse(RenderedRelayed.Text.replace('hosted=false', 'hosted=true'), Tenant), /another value than the run's for hosted/)
        assert.throws(() => RenderedEngineInstall.Parse(RenderedRelayed.Text.replace('level=connected', 'level=standalone'), Tenant), /another value than the run's for level/)
        assert.throws(() => RenderedEngineInstall.Parse(RenderedRelayed.Text + ' --set level=connected', Tenant), /sets twice: level/)
    })
})

/** helm and kubectl, standing in: records every argument vector; the agent pod can be listed and deleted. */
class FakeCluster implements IProcessRunner
{
    public readonly Calls: string[][] = []
    public Installed = false
    public Pods = ['pragmatic-hive-agent-1']
    public Deleted = 0
    /** The pod the Deployment starts after a delete ('' none). */
    public Replacement = 'pragmatic-hive-agent-2'

    public async Run(program: string, argv: readonly string[]): Promise<ProcessResult>
    {
        this.Calls.push([program, ...argv])
        if (program === 'helm' && argv.includes('install'))
        {
            this.Installed = true
            return new ProcessResult(0, '', '')
        }
        if (program === 'helm' && argv.includes('uninstall'))
        {
            return this.Installed ? new ProcessResult(0, '', '') : new ProcessResult(1, '', 'Error: release: not found')
        }
        if (argv.includes('namespaces'))
        {
            return new ProcessResult(0, JSON.stringify({ items: ['default', 'pragmatic-system'].map(name => ({ metadata: { name } })) }), '')
        }
        if (argv.includes('delete') && argv.includes('pod'))
        {
            this.Deleted += 1
            this.Pods = this.Replacement === '' ? [] : [this.Replacement]
            return new ProcessResult(0, '', '')
        }
        if (argv.includes('delete'))
        {
            this.Installed = false
            return new ProcessResult(0, '', '')
        }
        if (argv.includes('pods'))
        {
            return new ProcessResult(0, JSON.stringify({ items: this.Pods.map(name => ({ metadata: { name } })) }), '')
        }
        if (argv.includes(CustomerCluster.OwnerSecret))
        {
            const data = { email: Buffer.from('owner@hives').toString('base64'), password: Buffer.from('Initial-Owner-Password-0123456789').toString('base64') }
            return this.Installed ? new ProcessResult(0, JSON.stringify({ data }), '') : new ProcessResult(1, '', 'NotFound')
        }
        return new ProcessResult(1, '', 'unexpected')
    }
}

class FakeNetwork implements IRelayedNetwork
{
    public readonly Records = new Map<string, string[]>([['agent.example', [Frontdoor]]])
    public readonly Asked: string[] = []
    public Statuses: number[] = []
    public Fallback = 200

    public async ResolveIpv4(host: string): Promise<string[]>
    {
        return this.Records.get(host) ?? []
    }

    public async Status(url: string): Promise<number>
    {
        this.Asked.push(url)
        return this.Statuses.shift() ?? this.Fallback
    }
}

class ProofWorld
{
    public readonly Clock = new FakeClock()
    public readonly Waiter = new Waiter(this.Clock, 1000, new LegAbort())
    public readonly Evidence = new TestEvidence()
    public readonly Runner = new FakeCluster()
    public readonly Network = new FakeNetwork()
    public readonly Context = new JourneyContext(RunId, JourneyPath.Relayed)

    public constructor()
    {
        this.Context.Set(JourneyKeys.ConsoleHost, Host)
        this.Context.Set(JourneyKeys.IdpHost, IdpHost)
        this.Context.Set(JourneyKeys.ConsoleUrl, Url)
        this.Network.Records.set(Host, [Frontdoor])
        this.Network.Records.set(IdpHost, [Frontdoor])
    }

    public Leg(): RelayedProofLeg
    {
        return new RelayedProofLeg(new CustomerCluster(this.Runner, 'pragmatic-customer', new LegAbort()), this.Network, 'agent.example', this.Waiter, this.Evidence.Evidence)
    }

    public get Lines(): string
    {
        return this.Evidence.Sink.Lines.join('\n')
    }
}

describe('RelayedProofLeg', () =>
{
    it('asserts both A records are the frontdoor, the console answers 200, then deletes the agent pod and sees 200 again with a new pod', async () =>
    {
        const world = new ProofWorld()
        await world.Leg().Run(world.Context)
        assert.match(world.Lines, new RegExp(Host.replace(/\./g, '\\.') + ' resolves to the frontdoor: ' + Frontdoor))
        assert.match(world.Lines, new RegExp(IdpHost.replace(/\./g, '\\.') + ' resolves to the frontdoor'))
        assert.match(world.Lines, /answers 200 through the tunnel/)
        assert.match(world.Lines, /deleted the hive agent pod pragmatic-hive-agent-1/)
        assert.match(world.Lines, /answered 200 again, with a new hive agent pod, within one minute/)
        assert.equal(world.Runner.Deleted, 1)
        assert.deepEqual(world.Network.Asked.every(asked => asked === Url), true)
        const kill = world.Runner.Calls.find(call => call.includes('delete') && call.includes('pod'))
        assert.deepEqual(kill, ['kubectl', '--context', 'kind-pragmatic-customer', 'delete', 'pod', '--namespace', 'pragmatic-system', '-l', 'app.kubernetes.io/component=pragmatic-hive-agent', '--grace-period=0', '--force', '--wait=false'])
        world.Evidence.Folder.Dispose()
    })

    it('waits for the answer while the tunnel is not yet admitted (non-200 first)', async () =>
    {
        const world = new ProofWorld()
        world.Network.Statuses = [0, 502, 404]
        await world.Leg().Run(world.Context)
        assert.ok(world.Network.Asked.length >= 4)
        world.Evidence.Folder.Dispose()
    })

    it('fails when a name resolves to an address that is not the frontdoor', async () =>
    {
        const world = new ProofWorld()
        world.Network.Records.set(Host, ['198.51.100.9'])
        await assert.rejects(world.Leg().Run(world.Context), WaitTimeoutError)
        world.Evidence.Folder.Dispose()
    })

    it('fails when a name has no A record', async () =>
    {
        const world = new ProofWorld()
        world.Network.Records.delete(IdpHost)
        await assert.rejects(world.Leg().Run(world.Context), WaitTimeoutError)
        world.Evidence.Folder.Dispose()
    })

    it('fails when the console does not come back within a minute of the pod deletion', async () =>
    {
        const world = new ProofWorld()
        // 200 before the kill, then never again.
        let calls = 0
        world.Network.Status = async (): Promise<number> => (calls++ === 0 ? 200 : 502)
        await assert.rejects(world.Leg().Run(world.Context), WaitTimeoutError)
        assert.equal(world.Runner.Deleted, 1)
        world.Evidence.Folder.Dispose()
    })

    it('fails when no new agent pod appears even though the console still answers', async () =>
    {
        const world = new ProofWorld()
        world.Runner.Replacement = ''
        await assert.rejects(world.Leg().Run(world.Context), WaitTimeoutError)
        world.Evidence.Folder.Dispose()
    })

    it('fails when there is no agent pod to delete', async () =>
    {
        const world = new ProofWorld()
        world.Runner.Pods = []
        await assert.rejects(world.Leg().Run(world.Context), /no hive agent pod to delete/)
        world.Evidence.Folder.Dispose()
    })

    it('has nothing to clean', async () =>
    {
        const world = new ProofWorld()
        await world.Leg().Clean(world.Context)
        assert.match(world.Lines, /nothing to clean/)
        world.Evidence.Folder.Dispose()
    })
})

/** The certificate probe standing in. */
class FakeTrust implements IConsoleTrust
{
    public readonly Asked: { Hosts: string[], Port: number }[] = []

    public async Pins(hosts: readonly string[], port: number): Promise<string[]>
    {
        this.Asked.push({ Hosts: [...hosts], Port: port })
        return ['pin-ingress']
    }
}

class EnrolWorld
{
    public readonly Browser = new FakeBrowser()
    public readonly Clock = new FakeClock()
    public readonly Abort = new LegAbort()
    public readonly Waiter = new Waiter(this.Clock, 1000, this.Abort)
    public readonly Evidence = new TestEvidence()
    public readonly Runner = new FakeCluster()
    public readonly Trust = new FakeTrust()
    public readonly Context = new JourneyContext(RunId, JourneyPath.Relayed)
    public readonly ClientName = 'journey-run-0001'
    public Enrolled = false
    public SignedIn = false
    public Left = false
    public ConnectedLevel = ''
    public PickedRelayed = false
    /** The page shows the command as one text element and no captions (instead of wrapped lines between captions). */
    public WholeCommand = false

    public constructor()
    {
        this.Context.Set(JourneyKeys.ClientName, this.ClientName)
        this.Context.Set(JourneyKeys.Tenant, Tenant)
        this.WireCabinet()
        this.WireConsole()
    }

    public Leg(): RelayedInstallAndEnrolLeg
    {
        const cabinet = new CabinetPage(Cabinet, this.Waiter)
        const identity = new JourneyIdentity(JourneyPath.Relayed, 'pragmatic-lab.com', 's'.repeat(40))
        const session = new CustomerSession(this.Browser, cabinet, new CentralLoginPage('login.example', this.Waiter), identity, 'login.example', this.Waiter)
        return new RelayedInstallAndEnrolLeg(this.Browser, new CabinetHivesPage(session, cabinet, this.Browser, this.Waiter), new CustomerCluster(this.Runner, 'pragmatic-customer', this.Abort), this.Trust, this.Waiter, this.Evidence.Evidence)
    }

    private ShowCabinet(extra: readonly string[] = []): void
    {
        const H = CabinetHivesPage
        const p = this.Browser.Current
        const texts = [CabinetPage.AccountTitle, this.ClientName, H.NavLabel, H.AddTitle, H.EnrolledLevel, H.OwnDomainOption, H.StartButton, ...extra]
        p.Rows.clear()
        if (this.Enrolled)
        {
            const row = [Hive, this.Left ? H.LeftText : H.HealthyText, H.LeaveButton]
            texts.push(...row)
            p.Rows.set(Hive, row)
        }
        p.Show(Cabinet + CabinetPage.RootPath, texts, [])
    }

    private WireCabinet(): void
    {
        const H = CabinetHivesPage
        const p = this.Browser.Current
        p.OnGoto.set(Cabinet + CabinetPage.RootPath, () => this.ShowCabinet())
        p.OnClick.set(H.OwnDomainOption, () => this.ShowCabinet([H.RelayedOption]))
        p.OnClick.set(H.RelayedOption, () =>
        {
            this.PickedRelayed = true
            this.ShowCabinet()
            p.Selectors.set(H.LabelSelector, 1)
            // The platform's suggestion pre-fills the label box.
            p.InputValues.set(H.LabelSelector, 'journey-suggested-7x2k')
        })
        p.OnClick.set(H.StartButton, () =>
        {
            // One element drawn as wrapped lines: its text has no space where a line breaks (Mural draws one SVG text per line).
            p.DrawnLines.set(RenderedRelayed.Lines.join(''), RenderedRelayed.Lines)
            this.ShowCabinet(this.WholeCommand
                ? [RenderedRelayed.Lines.join(''), Code]
                : [H.InstallCaption, ...RenderedRelayed.Lines, H.CodeCaption, Code])
        })
        p.OnClick.set(H.LeaveButton, () =>
        {
            this.Left = true
            this.ShowCabinet()
        })
    }

    private WireConsole(): void
    {
        const c = this.Browser.Console
        const E = EngineConsolePage
        c.OnGoto.set(Url, () =>
        {
            if (!this.SignedIn)
            {
                c.Show('https://' + IdpHost + '/login', [E.SignInButton, E.PasswordLabel], [[E.EmailSelector, 1], [E.PasswordSelector, 1]])
                return
            }
            c.Show(Url, [E.OverviewConnection], [])
        })
        c.OnClick.set(E.SignInButton, () =>
        {
            this.SignedIn = true
            c.Show(Url, [E.OverviewConnection], [])
        })
        c.OnClick.set(E.OverviewConnection, () =>
        {
            // Only the relayed address option's text is offered: the own-domain one would not match.
            c.Show(Url, [E.ConnectButton, E.EnrolledLevel, Host + E.RelayedAddressSuffix], [[E.CodeSelector, 1]])
        })
        c.OnClick.set(E.ConnectButton, () =>
        {
            this.Enrolled = true
            c.Show(Url, ['This hive is connected to Pragmatic as hive ' + Hive + ' (enrolled).'], [])
        })
    }
}

describe('RelayedInstallAndEnrolLeg', () =>
{
    it('installs with the relayed values, reaches the console on loopback via host mapping, connects with the code and sees Healthy', async () =>
    {
        const world = new EnrolWorld()
        await world.Leg().Run(world.Context)
        const install = world.Runner.Calls.filter(call => call[0] === 'helm' && call.includes('install'))
        assert.equal(install.length, 1)
        const sets = install[0].flatMap((arg, i) => (arg === '--set' ? [install[0][i + 1]] : []))
        // Exactly what the cabinet rendered, then the one test-injected flag: the staging ACME directory.
        assert.deepEqual(sets, [
            'level=connected', 'hosted=false', 'tenant.id=' + Tenant, 'console.host=' + Host,
            'console.address=relayed-hive-subdomain', 'tls.mode=self-signed',
            'agent.acmeDirectory=https://acme-staging-v02.api.letsencrypt.org/directory',
        ])
        assert.equal(world.PickedRelayed, true, 'the relayed option is selected in the cabinet')
        const cabinetCalls = world.Browser.Current.Calls
        assert.ok(cabinetCalls.indexOf('click ' + CabinetHivesPage.OwnDomainOption) < cabinetCalls.indexOf('click ' + CabinetHivesPage.RelayedOption), 'the console address pick is opened, then relayed chosen')
        assert.ok(cabinetCalls.includes('fill ' + CabinetHivesPage.LabelSelector + '#0 ' + Label), 'the run label replaces the suggestion')
        assert.ok(cabinetCalls.indexOf('fill ' + CabinetHivesPage.LabelSelector + '#0 ' + Label) < cabinetCalls.indexOf('click ' + CabinetHivesPage.StartButton), 'the label is entered before Start')
        assert.ok(!install[0].some(arg => arg.includes('tls.secretName') || arg.includes('localtest.me') || arg.includes('console.port')), 'no TLS Secret, no localtest.me, no console port')
        assert.deepEqual(world.Trust.Asked, [{ Hosts: [Host, IdpHost], Port: 28443 }])
        assert.deepEqual(world.Browser.ConsolePins, [['pin-ingress']])
        assert.deepEqual(world.Browser.ConsoleRules, ['MAP ' + Host + ' 127.0.0.1:28443, MAP ' + IdpHost + ' 127.0.0.1:28443'])
        assert.equal(world.Context.Get(JourneyKeys.Hive), Hive)
        assert.equal(world.Context.Get(JourneyKeys.HiveState), JourneyState.HiveEnrolled)
        assert.equal(world.Context.Get(JourneyKeys.ConsoleUrl), Url)
        assert.equal(world.Context.Get(JourneyKeys.ConsoleHost), Host)
        assert.equal(world.Context.Get(JourneyKeys.IdpHost), IdpHost)
        assert.ok(world.Browser.Console.Calls.some(call => call.startsWith('fill ' + EngineConsolePage.CodeSelector) && call.endsWith(' ' + Code)), 'the one-time code is typed into the console')
        assert.ok(world.Browser.Console.Calls.includes('click ' + EngineConsolePage.ConnectButton + ' near ' + Host + EngineConsolePage.RelayedAddressSuffix), 'Connect is pressed next to the relayed address option')
        assert.ok(!world.Evidence.Sink.Lines.join('\n').includes(Code), 'the code is never logged')
        world.Evidence.Folder.Dispose()
    })

    it('reads a command the page shows as one element by its drawn lines, a space at each wrap, with no caption bounds', async () =>
    {
        const world = new EnrolWorld()
        world.WholeCommand = true
        await world.Leg().Run(world.Context)
        assert.equal(world.Runner.Calls.filter(call => call[0] === 'helm' && call.includes('install')).length, 1)
        world.Evidence.Folder.Dispose()
    })

    it('leaves the hive and resets the cluster on clean', async () =>
    {
        const world = new EnrolWorld()
        const leg = world.Leg()
        await leg.Run(world.Context)
        await leg.Clean(world.Context)
        assert.equal(world.Left, true)
        assert.equal(world.Context.Get(JourneyKeys.HiveState), JourneyState.HiveLeft)
        assert.ok(world.Runner.Calls.filter(call => call.includes('uninstall')).length >= 2, 'reset before and after')
        world.Evidence.Folder.Dispose()
    })

    it('cleans nothing when the run never installed', async () =>
    {
        const world = new EnrolWorld()
        await world.Leg().Clean(world.Context)
        assert.deepEqual(world.Runner.Calls, [])
        world.Evidence.Folder.Dispose()
    })
})

describe('RelayedConsoleTrust', () =>
{
    it('pins the key served on loopback without needing a CA (the ingress holds no issued certificate before enrolment)', async () =>
    {
        const server = createServer({ cert: Fixture('fixture-leaf.crt'), key: Fixture('fixture-leaf.key') }, socket => socket.end())
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
        try
        {
            const port = (server.address() as AddressInfo).port
            const pins = await new RelayedConsoleTrust().Pins([Host, IdpHost], port, '')
            const der = Buffer.from(Fixture('fixture-leaf.crt').replace(/-----[A-Z ]+-----|\s/g, ''), 'base64')
            assert.deepEqual(pins, [ConsoleTrust.PinOfCertificate(der)])
        }
        finally
        {
            await new Promise<void>(resolve => server.close(() => resolve()))
        }
    })
})

describe('CustomerCluster agent pods', () =>
{
    it('lists the hive agent pods by the component label', async () =>
    {
        const runner = new FakeCluster()
        const cluster = new CustomerCluster(runner, 'pragmatic-customer', new LegAbort())
        assert.deepEqual(await cluster.AgentPods(), ['pragmatic-hive-agent-1'])
        assert.deepEqual(runner.Calls[0], ['kubectl', '--context', 'kind-pragmatic-customer', 'get', 'pods', '--namespace', 'pragmatic-system', '-l', 'app.kubernetes.io/component=pragmatic-hive-agent', '-o', 'json'])
    })
})
