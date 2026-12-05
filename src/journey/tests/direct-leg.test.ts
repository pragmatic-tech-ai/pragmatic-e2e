import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { CabinetHivesPage } from '../drivers/cabinet-hives-page.js'
import { CabinetPage } from '../drivers/cabinet-page.js'
import { CentralLoginPage } from '../drivers/central-login-page.js'
import { CustomerSession } from '../drivers/customer-session.js'
import { EngineConsolePage } from '../drivers/engine-console-page.js'
import { JourneyContext } from '../journey-context.js'
import { JourneyPath, JourneyPaths } from '../journey-path.js'
import { DirectInstallAndEnrolLeg } from '../legs/direct-install-and-enrol-leg.js'
import { DirectProofLeg } from '../legs/direct-proof-leg.js'
import { JourneyKeys, JourneyLegName, JourneyState } from '../legs/journey-keys.js'
import { AuthoritativeDnsPoller, type IAuthoritativeDns } from '../live/authoritative-dns.js'
import { CustomerCluster } from '../live/customer-cluster.js'
import { DirectEngineInstall } from '../live/direct-engine-install.js'
import { DirectHive } from '../live/direct-hive.js'
import { EngineInstallCommand } from '../live/engine-install-command.js'
import { IngressServiceSimulator } from '../live/ingress-service-simulator.js'
import { JourneyIdentity } from '../live/journey-identity.js'
import { ProcessResult, type IProcessRunner } from '../live/process-runner.js'
import { RelayedHive } from '../live/relayed-hive.js'
import { LegAbort, Waiter, WaitTimeoutError } from '../waiter.js'
import { FakeBrowser, FakeClock, TestEvidence } from './journey-fakes.js'

const Cabinet = 'https://cabinet.example'
const RunId = '20261205t1200-ab12'
const Tenant = 'journey-' + RunId + '-d'
const Label = DirectHive.LabelFor(RunId, Tenant)
const Host = Label + '.hives.pragmatic-tech.ai'
const IdpHost = Label + '-idp.hives.pragmatic-tech.ai'
const Url = 'https://' + Host + '/'
const Hive = 'hvabcdefghij'
const Code = 'pe1-ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const Version = '0.1.0-early.42'
const First = '10.0.0.1'
const Second = '10.0.0.2'
const Kubectl = ['kubectl', '--context', 'kind-pragmatic-customer', '--namespace', 'ingress-nginx']
const StatusPatch = (address: string): string[] => [...Kubectl, 'patch', 'svc', 'ingress-nginx-controller', '--subresource=status', '--type=merge', '-p', JSON.stringify({ status: { loadBalancer: { ingress: [{ ip: address }] } } })]
const ClearPatch = [...Kubectl, 'patch', 'svc', 'ingress-nginx-controller', '--subresource=status', '--type=merge', '-p', '{"status":{"loadBalancer":{"ingress":null}}}']
const TypePatch = (type: string): string[] => [...Kubectl, 'patch', 'svc', 'ingress-nginx-controller', '--type=merge', '-p', JSON.stringify({ spec: { type } })]
const GetType = [...Kubectl, 'get', 'svc', 'ingress-nginx-controller', '-o', 'jsonpath={.spec.type}']

describe('DirectHive', () =>
{
    it('derives a deterministic single DNS label, distinct from the relayed hive of the same run and tenant', () =>
    {
        assert.equal(Label, DirectHive.LabelFor(RunId, Tenant))
        assert.match(Label, /^journey-20261205t1200-ab12-d-d-[0-9a-f]{4}$/)
        assert.notEqual(Label, RelayedHive.LabelFor(RunId, Tenant))
        assert.notEqual(Label, DirectHive.LabelFor('20261205t1300-cd34', Tenant))
        assert.equal(DirectHive.HostFor(Label), Host)
        assert.equal(DirectHive.IdpHostFor(Label), IdpHost)
        assert.equal(DirectHive.UrlFor(Label), Url)
        assert.equal(DirectHive.IngressAddress, '203.0.113.10')
        assert.equal(DirectHive.ReprovisionedAddress, '203.0.113.20')
        assert.equal(DirectHive.Zone, 'pragmatic-tech.ai')
    })

    it('refuses a label that is not one DNS label', () =>
    {
        assert.throws(() => DirectHive.LabelFor(RunId, 'Journey_Upper'), /not one DNS label/)
        assert.throws(() => DirectHive.LabelFor(RunId, 'a'.repeat(58)), /not one DNS label/)
    })
})

describe('JourneyPaths (direct)', () =>
{
    it('names the direct path, which a bare run does not include', () =>
    {
        assert.deepEqual(JourneyPaths.Parse('direct'), [JourneyPath.Direct])
        assert.deepEqual(JourneyPaths.Parse('relayed,direct'), [JourneyPath.Relayed, JourneyPath.Direct])
        assert.ok(JourneyPaths.All.includes(JourneyPath.Direct))
        assert.ok(!JourneyPaths.Default.includes(JourneyPath.Direct))
        assert.throws(() => JourneyPaths.Parse('direct,direct'), /twice/)
    })
})

describe('DirectEngineInstall', () =>
{
    it('installs the cabinet-named chart version and tenant with the direct values and the staging ACME overlay, as an argument vector', () =>
    {
        const named = EngineInstallCommand.Parse('helm install pragmatic-engine oci://ghcr.io/pragmatic-tech-ai/charts/pragmatic-engine --version ' + Version, '--set tenant.id=' + Tenant, Tenant)
        assert.deepEqual(DirectEngineInstall.Argv(named, Host, 'kind-pragmatic-customer', RelayedHive.StagingAcmeDirectory), [
            '--kube-context', 'kind-pragmatic-customer', 'install', 'pragmatic-engine', 'oci://ghcr.io/pragmatic-tech-ai/charts/pragmatic-engine', '--version', Version,
            '--namespace', 'pragmatic-system', '--create-namespace',
            '--set', 'level=connected',
            '--set', 'hosted=false',
            '--set', 'tenant.id=' + Tenant,
            '--set', 'console.host=' + Host,
            '--set', 'console.address=hive-subdomain',
            '--set', 'tls.mode=self-signed',
            '--set', 'agent.acmeDirectory=https://acme-staging-v02.api.letsencrypt.org/directory',
            '--wait', '--timeout', '7m',
        ])
    })
})

/** Standing in for kubectl: the Service's type and status, with scripted refusals. */
class FakeKubectl implements IProcessRunner
{
    public readonly Calls: string[][] = []
    public Type = 'NodePort'
    public RefuseStatusUnlessLoadBalancer = false
    public RefuseAll = false
    public OnStatus: (address: string | undefined) => void = () => undefined

    public async Run(program: string, argv: readonly string[]): Promise<ProcessResult>
    {
        this.Calls.push([program, ...argv])
        if (argv.includes('jsonpath={.spec.type}'))
        {
            return new ProcessResult(0, this.Type, '')
        }
        const patch = argv[argv.indexOf('-p') + 1]
        if (argv.includes('--subresource=status'))
        {
            if (this.RefuseAll || (this.RefuseStatusUnlessLoadBalancer && this.Type !== 'LoadBalancer'))
            {
                return new ProcessResult(1, '', 'refused')
            }
            this.OnStatus((JSON.parse(patch) as { status: { loadBalancer: { ingress: { ip: string }[] | null } } }).status.loadBalancer.ingress?.[0]?.ip)
            return new ProcessResult(0, '', '')
        }
        this.Type = (JSON.parse(patch) as { spec: { type: string } }).spec.type
        return new ProcessResult(0, '', '')
    }
}

describe('IngressServiceSimulator', () =>
{
    it('sets the Service status through the status subresource and reports no type change', async () =>
    {
        const kubectl = new FakeKubectl()
        const change = await new IngressServiceSimulator(kubectl, 'kind-pragmatic-customer').Simulate('203.0.113.20')
        assert.deepEqual(kubectl.Calls, [['kubectl', ...GetType.slice(1)], ['kubectl', ...StatusPatch('203.0.113.20').slice(1)]])
        assert.equal(change.OriginalType, 'NodePort')
        assert.equal(change.TypeSwitched, false)
    })

    it('switches the Service to LoadBalancer when the status is refused, retries, and records the original type', async () =>
    {
        const kubectl = new FakeKubectl()
        kubectl.RefuseStatusUnlessLoadBalancer = true
        const change = await new IngressServiceSimulator(kubectl, 'kind-pragmatic-customer').Simulate('203.0.113.20')
        assert.deepEqual(kubectl.Calls.map(call => call.slice(1)), [GetType.slice(1), StatusPatch('203.0.113.20').slice(1), TypePatch('LoadBalancer').slice(1), StatusPatch('203.0.113.20').slice(1)])
        assert.equal(change.OriginalType, 'NodePort')
        assert.equal(change.TypeSwitched, true)
    })

    it('fails when the status is refused even as a LoadBalancer', async () =>
    {
        const kubectl = new FakeKubectl()
        kubectl.RefuseAll = true
        await assert.rejects(new IngressServiceSimulator(kubectl, 'kind-pragmatic-customer').Simulate('203.0.113.20'), /refused/)
    })

    it('restores: clears the status, then the original type only when it was switched', async () =>
    {
        const kubectl = new FakeKubectl()
        const simulator = new IngressServiceSimulator(kubectl, 'kind-pragmatic-customer')
        await simulator.Restore(undefined)
        assert.deepEqual(kubectl.Calls.map(call => call.slice(1)), [ClearPatch.slice(1)])
        kubectl.Calls.length = 0
        kubectl.Type = 'LoadBalancer'
        await simulator.Restore('NodePort')
        assert.deepEqual(kubectl.Calls.map(call => call.slice(1)), [ClearPatch.slice(1), TypePatch('NodePort').slice(1)])
        assert.equal(kubectl.Type, 'NodePort')
    })

    it('still restores the type when clearing the status fails, then reports both', async () =>
    {
        const kubectl = new FakeKubectl()
        kubectl.RefuseAll = true
        await assert.rejects(new IngressServiceSimulator(kubectl, 'kind-pragmatic-customer').Restore('NodePort'), /refused|clearing/)
        assert.ok(kubectl.Calls.some(call => call.includes('{"spec":{"type":"NodePort"}}')))
    })
})

class FakeDns implements IAuthoritativeDns
{
    public readonly Asked: string[] = []
    public Answers: string[][] = []
    public Fallback: string[] = []

    public async ResolveIpv4(host: string): Promise<string[]>
    {
        this.Asked.push(host)
        return this.Answers.shift() ?? this.Fallback
    }
}

class DnsWorld
{
    public readonly Clock = new FakeClock()
    public readonly Waiter = new Waiter(this.Clock, 1000, new LegAbort())
    public readonly Dns = new FakeDns()
    public readonly Poller = new AuthoritativeDnsPoller(this.Dns, this.Waiter)
}

describe('AuthoritativeDnsPoller', () =>
{
    it('waits until the record is exactly the expected address (not yet, then met)', async () =>
    {
        const world = new DnsWorld()
        world.Dns.Answers = [[], ['198.51.100.1'], ['203.0.113.10', '198.51.100.1']]
        world.Dns.Fallback = ['203.0.113.10']
        await world.Poller.AwaitAddress(Host, '203.0.113.10', 60_000, 5_000)
        assert.equal(world.Dns.Asked.length, 4)
        assert.ok(world.Dns.Asked.every(asked => asked === Host))
    })

    it('fails by name once the budget is exceeded', async () =>
    {
        const world = new DnsWorld()
        world.Dns.Fallback = ['203.0.113.10']
        await assert.rejects(world.Poller.AwaitAddress(Host, '203.0.113.20', 60_000, 5_000), WaitTimeoutError)
    })

    it('waits until the name is gone (no records)', async () =>
    {
        const world = new DnsWorld()
        world.Dns.Answers = [['203.0.113.20'], ['203.0.113.20']]
        await world.Poller.AwaitGone(Host, 60_000, 5_000)
        assert.equal(world.Dns.Asked.length, 3)
    })

    it('fails when the name never goes', async () =>
    {
        const world = new DnsWorld()
        world.Dns.Fallback = ['203.0.113.20']
        await assert.rejects(world.Poller.AwaitGone(Host, 60_000, 5_000), WaitTimeoutError)
    })
})

class ProofWorld
{
    public readonly Clock = new FakeClock()
    public readonly Waiter = new Waiter(this.Clock, 1000, new LegAbort())
    public readonly Evidence = new TestEvidence()
    public readonly Kubectl = new FakeKubectl()
    public readonly Dns = new FakeDns()
    public readonly Context = new JourneyContext(RunId, JourneyPath.Direct)
    /** The record the platform publishes; re-pointed when the Service status is set. */
    public Record = [DirectHive.IngressAddress]
    public Repoints = true

    public constructor()
    {
        this.Context.Set(JourneyKeys.ConsoleHost, Host)
        this.Dns.ResolveIpv4 = async (host: string): Promise<string[]> =>
        {
            this.Dns.Asked.push(host)
            return this.Record
        }
        this.Kubectl.OnStatus = address =>
        {
            if (this.Repoints && address !== undefined)
            {
                this.Record = [address]
            }
        }
    }

    public Leg(): DirectProofLeg
    {
        return new DirectProofLeg(new IngressServiceSimulator(this.Kubectl, 'kind-pragmatic-customer'), new AuthoritativeDnsPoller(this.Dns, this.Waiter), this.Evidence.Evidence)
    }

    public get Lines(): string
    {
        return this.Evidence.Sink.Lines.join('\n')
    }
}

describe('DirectProofLeg', () =>
{
    it('sees the enrolment address, simulates a load balancer re-provision, sees the record re-point, and records the evidence', async () =>
    {
        const world = new ProofWorld()
        await world.Leg().Run(world.Context)
        assert.deepEqual(world.Record, ['203.0.113.20'])
        assert.deepEqual(world.Kubectl.Calls.map(call => call.slice(1)), [GetType.slice(1), StatusPatch('203.0.113.20').slice(1)])
        assert.match(world.Lines, /203\.0\.113\.10/)
        assert.match(world.Lines, /re-pointed to 203\.0\.113\.20/)
        assert.equal(world.Context.Get(JourneyKeys.IngressSimulation), JourneyState.IngressSimulated)
        assert.equal(world.Context.Get(JourneyKeys.IngressServiceType), undefined)
        world.Evidence.Folder.Dispose()
    })

    it('records the original type in the context when it had to switch the Service to LoadBalancer', async () =>
    {
        const world = new ProofWorld()
        world.Kubectl.RefuseStatusUnlessLoadBalancer = true
        await world.Leg().Run(world.Context)
        assert.equal(world.Context.Get(JourneyKeys.IngressServiceType), 'NodePort')
        assert.match(world.Lines, /switched the ingress-nginx-controller Service from NodePort to LoadBalancer/)
        world.Evidence.Folder.Dispose()
    })

    it('fails when the record never carries the enrolment address, and changes nothing', async () =>
    {
        const world = new ProofWorld()
        world.Record = ['198.51.100.1']
        await assert.rejects(world.Leg().Run(world.Context), WaitTimeoutError)
        assert.deepEqual(world.Kubectl.Calls, [])
        world.Evidence.Folder.Dispose()
    })

    it('fails when the record is not re-pointed after the simulated re-provision', async () =>
    {
        const world = new ProofWorld()
        world.Repoints = false
        await assert.rejects(world.Leg().Run(world.Context), WaitTimeoutError)
        assert.equal(world.Context.Get(JourneyKeys.IngressSimulation), JourneyState.IngressSimulated)
        world.Evidence.Folder.Dispose()
    })

    it('cleans: restores the Service (status and recorded type), and does nothing when nothing was changed', async () =>
    {
        const world = new ProofWorld()
        await world.Leg().Clean(world.Context)
        assert.equal(world.Kubectl.Calls.length, 0, 'nothing was changed: nothing is restored')
        world.Kubectl.RefuseStatusUnlessLoadBalancer = true
        const leg = world.Leg()
        await leg.Run(world.Context)
        world.Kubectl.Calls.length = 0
        await leg.Clean(world.Context)
        assert.deepEqual(world.Kubectl.Calls.map(call => call.slice(1)), [ClearPatch.slice(1), TypePatch('NodePort').slice(1)])
        assert.equal(world.Kubectl.Type, 'NodePort')
        assert.equal(world.Context.Get(JourneyKeys.IngressSimulation), JourneyState.IngressRestored)
        world.Evidence.Folder.Dispose()
    })
})

/** helm and kubectl for the proof cluster, standing in. */
class FakeCluster implements IProcessRunner
{
    public readonly Calls: string[][] = []
    public Installed = false
    public ExistingTenant: string | undefined

    public async Run(program: string, argv: readonly string[]): Promise<ProcessResult>
    {
        this.Calls.push([program, ...argv])
        if (program === 'helm' && argv.includes('install'))
        {
            this.Installed = true
            return new ProcessResult(0, '', '')
        }
        if (program === 'helm' && argv.includes('values'))
        {
            const tenant = this.Installed ? Tenant : this.ExistingTenant
            return tenant === undefined ? new ProcessResult(1, '', 'Error: release: not found') : new ProcessResult(0, JSON.stringify({ tenant: { id: tenant } }), '')
        }
        if (program === 'helm' && argv.includes('uninstall'))
        {
            return this.Installed ? new ProcessResult(0, '', '') : new ProcessResult(1, '', 'Error: release: not found')
        }
        if (argv.includes('namespaces'))
        {
            return new ProcessResult(0, JSON.stringify({ items: ['default', 'pragmatic-system'].map(name => ({ metadata: { name } })) }), '')
        }
        if (argv.includes('delete'))
        {
            this.Installed = false
            return new ProcessResult(0, '', '')
        }
        if (argv.includes(CustomerCluster.OwnerSecret))
        {
            const data = { email: Buffer.from('owner@hives').toString('base64'), password: Buffer.from('Initial-Owner-Password-0123456789').toString('base64') }
            return this.Installed ? new ProcessResult(0, JSON.stringify({ data }), '') : new ProcessResult(1, '', 'NotFound')
        }
        return new ProcessResult(1, '', 'unexpected')
    }
}

class FakeTrust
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
    public readonly Dns = new FakeDns()
    public readonly Context = new JourneyContext(RunId, JourneyPath.Direct)
    public readonly ClientName = 'journey-run-0001'
    public Enrolled = false
    public SignedIn = false
    public Left = false
    public PickedOther = false
    public Lines: readonly string[] = [
        'helm install pragmatic-engine oci://ghcr.io/pragmatic-tech-ai/charts/pragmatic-engine --version ' + Version,
        '--namespace pragmatic-system --create-namespace --set tenant.id=' + Tenant + ' --set console.host=YOUR-CONSOLE-HOST',
    ]

    public constructor()
    {
        this.Context.Set(JourneyKeys.ClientName, this.ClientName)
        this.Context.Set(JourneyKeys.Tenant, Tenant)
        this.WireCabinet()
        this.WireConsole()
    }

    public Leg(withDns: boolean = true): DirectInstallAndEnrolLeg
    {
        const cabinet = new CabinetPage(Cabinet, this.Waiter)
        const identity = new JourneyIdentity(JourneyPath.Direct, 'pragmatic-lab.com', 's'.repeat(40))
        const session = new CustomerSession(this.Browser, cabinet, new CentralLoginPage('login.example', this.Waiter), identity, 'login.example', this.Waiter)
        return new DirectInstallAndEnrolLeg(this.Browser, new CabinetHivesPage(session, cabinet, this.Browser, this.Waiter), new CustomerCluster(this.Runner, 'pragmatic-customer', this.Abort), this.Trust, this.Waiter, this.Evidence.Evidence, withDns ? new AuthoritativeDnsPoller(this.Dns, this.Waiter) : undefined)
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
        p.OnClick.set(H.RelayedOption, () => { this.PickedOther = true })
        p.OnClick.set(H.StartButton, () => this.ShowCabinet([H.InstallCaption, ...this.Lines, H.CodeCaption, Code]))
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
            c.Show(Url, [E.ConnectButton, E.EnrolledLevel, Host + E.DirectAddressSuffix], [[E.CodeSelector, 1], [E.IngressAddressSelector, 1]])
        })
        c.OnClick.set(E.ConnectButton, () =>
        {
            this.Enrolled = true
            c.Show(Url, ['This hive is connected to Pragmatic as hive ' + Hive + ' (enrolled).'], [])
        })
    }
}

describe('DirectInstallAndEnrolLeg', () =>
{
    it('installs the cabinet-named chart with the direct values, connects with the ingress address, and sees Healthy', async () =>
    {
        const world = new EnrolWorld()
        await world.Leg().Run(world.Context)
        const install = world.Runner.Calls.filter(call => call[0] === 'helm' && call.includes('install'))
        assert.equal(install.length, 1)
        const sets = install[0].flatMap((arg, i) => (arg === '--set' ? [install[0][i + 1]] : []))
        assert.deepEqual(sets, [
            'level=connected', 'hosted=false', 'tenant.id=' + Tenant, 'console.host=' + Host, 'console.address=hive-subdomain', 'tls.mode=self-signed',
            'agent.acmeDirectory=https://acme-staging-v02.api.letsencrypt.org/directory',
        ])
        assert.ok(install[0].includes('kind-pragmatic-customer'))
        assert.ok(!install[0].some(arg => arg.includes('kind-pragmatic-hive')))
        assert.equal(world.PickedOther, false, 'the cabinet default (own domain) is kept: no direct option is offered there')
        assert.deepEqual(world.Trust.Asked, [{ Hosts: [Host, IdpHost], Port: 28443 }])
        assert.deepEqual(world.Browser.ConsolePins, [['pin-ingress']])
        assert.deepEqual(world.Browser.ConsoleRules, ['MAP ' + Host + ' 127.0.0.1:28443, MAP ' + IdpHost + ' 127.0.0.1:28443'])
        const calls = world.Browser.Console.Calls
        assert.ok(calls.some(call => call.startsWith('fill ' + EngineConsolePage.CodeSelector) && call.endsWith(' ' + Code)))
        assert.ok(calls.some(call => call.startsWith('fill ' + EngineConsolePage.IngressAddressSelector) && call.endsWith(' 203.0.113.10')), 'the ingress address is typed')
        assert.ok(calls.indexOf('click ' + EngineConsolePage.ConnectButton + ' near ' + Host + EngineConsolePage.DirectAddressSuffix) > calls.findIndex(call => call.startsWith('fill ' + EngineConsolePage.IngressAddressSelector)))
        assert.equal(world.Context.Get(JourneyKeys.Hive), Hive)
        assert.equal(world.Context.Get(JourneyKeys.HiveState), JourneyState.HiveEnrolled)
        assert.equal(world.Context.Get(JourneyKeys.ConsoleUrl), Url)
        assert.equal(world.Context.Get(JourneyKeys.ConsoleHost), Host)
        assert.equal(world.Context.Get(JourneyKeys.IdpHost), IdpHost)
        assert.ok(!world.Evidence.Sink.Lines.join('\n').includes(Code), 'the code is never logged')
        world.Evidence.Folder.Dispose()
    })

    it('refuses to start when the proof cluster already holds an engine of a non-journey tenant, touching nothing', async () =>
    {
        const world = new EnrolWorld()
        world.Runner.ExistingTenant = 'acme-prod'
        await assert.rejects(world.Leg().Run(world.Context), /non-journey tenant/)
        assert.ok(!world.Runner.Calls.some(call => call.includes('uninstall') || call.includes('install') || call.includes('delete')))
        world.Evidence.Folder.Dispose()
    })

    it('leaves the hive, resets the cluster, then checks the record is gone at the authoritative servers', async () =>
    {
        const world = new EnrolWorld()
        const leg = world.Leg()
        await leg.Run(world.Context)
        world.Dns.Answers = [['203.0.113.20']]
        await leg.Clean(world.Context)
        assert.equal(world.Left, true)
        assert.equal(world.Context.Get(JourneyKeys.HiveState), JourneyState.HiveLeft)
        assert.ok(world.Runner.Calls.filter(call => call.includes('uninstall')).length >= 2)
        assert.ok(world.Dns.Asked.length >= 2 && world.Dns.Asked.every(asked => asked === Host))
        assert.match(world.Evidence.Sink.Lines.join('\n'), /record .* is gone/)
        world.Evidence.Folder.Dispose()
    })

    it('does not fail the clean when the record is merely slow to go; it logs it', async () =>
    {
        const world = new EnrolWorld()
        const leg = world.Leg()
        await leg.Run(world.Context)
        world.Dns.Fallback = ['203.0.113.20']
        await leg.Clean(world.Context)
        assert.match(world.Evidence.Sink.Lines.join('\n'), /still answers/)
        world.Evidence.Folder.Dispose()
    })

    it('cleans nothing when the run never installed', async () =>
    {
        const world = new EnrolWorld()
        await world.Leg().Clean(world.Context)
        assert.deepEqual(world.Runner.Calls, [])
        assert.deepEqual(world.Dns.Asked, [])
        world.Evidence.Folder.Dispose()
    })
})

describe('direct leg names', () =>
{
    it('names the two legs', () =>
    {
        assert.equal(JourneyLegName.DirectInstallAndEnrol, 'direct-install-and-enrol')
        assert.equal(JourneyLegName.DirectProof, 'direct-proof')
    })
})
