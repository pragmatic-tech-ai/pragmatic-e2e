import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { LiveLoopPortalBuild, LiveLoopServices, LiveLoopStack, LiveLoopStackNames, LiveLoopStackSeed, type IPortalBuildRunner, type LiveLoopStackDescriptor, type LiveLoopStackFiles, type LiveLoopStackPlacement } from '../live-loop-stack.js'
import { RepositoryMissingError, RepositoryRoots } from '../../stack/repository-roots.js'
import { DevHostNames } from '../../dev/dev-host.js'
import { LiveLoopSignIn } from '../live-loop-stack-args.js'
import { type IEntitlementsLink, LiveLoopEntitlements } from '../live-loop-entitlements.js'
import type { EntitlementStatement } from '@pragmatic-tech-ai/pragmatic-entitlements-contract'

/** The clients ledger's link as the seed sees it: records each statement and answers `status`. */
class FakeEntitlementsLink implements IEntitlementsLink
{
    public readonly Statements: EntitlementStatement[] = []

    public constructor(private readonly status: number = LiveLoopEntitlements.StatusOk)
    {
    }

    public async PostStatement(statement: EntitlementStatement): Promise<number>
    {
        this.Statements.push(statement)
        return this.status
    }
}

class SeedFx
{
    public static readonly Now = new Date('2026-11-24T10:00:00.000Z')

    public static Seed(link: IEntitlementsLink = new FakeEntitlementsLink()): LiveLoopStackSeed
    {
        return new LiveLoopStackSeed(link, () => SeedFx.Now)
    }
}

describe('LiveLoopStackSeed', () =>
{
    it('delivers the client\'s ledger statement and nothing else: the hive is placed through the customer path, not seeded', async () =>
    {
        const link = new FakeEntitlementsLink()
        await SeedFx.Seed(link).Seed()
        assert.deepEqual(link.Statements, [LiveLoopEntitlements.Statement('e2e-client', 'E2E Client', SeedFx.Now)])
    })

    it('refuses when the console refuses the client\'s statement, naming the route and status', async () =>
    {
        await assert.rejects(SeedFx.Seed(new FakeEntitlementsLink(401)).Seed(), /seed step failed: \/internal\/entitlements\/v1\/statements status 401/)
    })
})

class RecordingBuildRunner implements IPortalBuildRunner
{
    public readonly Runs: { command: string; args: readonly string[]; cwd: string }[] = []

    public constructor(private readonly codes: number[] = [])
    {
    }

    public async Run(command: string, args: readonly string[], cwd: string): Promise<number>
    {
        this.Runs.push({ command, args, cwd })
        return this.codes.shift() ?? 0
    }
}

describe('LiveLoopPortalBuild', () =>
{
    const Portals = [join('D:', 'repos', 'pragmatic-platform-admin', 'portal'), join('D:', 'repos', 'pragmatic-tenant-admin', 'tenant-portal')]

    it('runs npm run build in each portal folder in order', async () =>
    {
        const runner = new RecordingBuildRunner()
        await new LiveLoopPortalBuild(runner).Build(Portals)
        assert.deepEqual(runner.Runs, [
            { command: 'npm', args: ['run', 'build'], cwd: Portals[0] },
            { command: 'npm', args: ['run', 'build'], cwd: Portals[1] },
        ])
    })

    it('stops at the first failed build, naming the portal and its exit code', async () =>
    {
        const runner = new RecordingBuildRunner([2])
        await assert.rejects(new LiveLoopPortalBuild(runner).Build(Portals), /admin portal build failed: portal exited 2/)
        assert.equal(runner.Runs.length, 1)
    })
})

/** A repositories folder holding empty platform-admin and tenant-admin checkouts (the portals the stack rebuilds). */
class ServicesFx
{
    public static With(body: (dir: string, services: LiveLoopServices) => void): void
    {
        const dir = mkdtempSync(join(tmpdir(), 'e2e-services-'))
        try
        {
            for (const repo of [LiveLoopServices.PlatformAdmin, LiveLoopServices.TenantAdmin])
            {
                mkdirSync(join(dir, repo))
            }
            body(dir, new LiveLoopServices(new RepositoryRoots(dir)))
        }
        finally
        {
            rmSync(dir, { recursive: true, force: true })
        }
    }
}

describe('LiveLoopServices', () =>
{
    it('builds platform admin\'s portal, then tenant admin\'s, from their repositories', () =>
    {
        ServicesFx.With((dir, services) =>
        {
            assert.deepEqual(services.PortalDirs(), [join(dir, 'pragmatic-platform-admin', 'portal'), join(dir, 'pragmatic-tenant-admin', 'tenant-portal')])
        })
    })

    it('refuses a portal whose repository is not checked out, naming it', () =>
    {
        const dir = mkdtempSync(join(tmpdir(), 'e2e-services-'))
        try
        {
            const services = new LiveLoopServices(new RepositoryRoots(dir))
            assert.throws(() => services.PortalDirs(), (err: unknown) => err instanceof RepositoryMissingError && err.message.includes('pragmatic-platform-admin'))
        }
        finally
        {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})

describe('LiveLoopStack.ReleaseEnv', () =>
{
    const N = LiveLoopStackNames

    it('points the release catalogue at the developer\'s GHCR read credential when that file exists', () =>
    {
        const seen: string[] = []
        const out = LiveLoopStack.ReleaseEnv({}, path => { seen.push(path); return true })
        assert.deepEqual(out, { [N.ReleaseCredentialEnvVar]: N.ReleaseCredentialFile })
        assert.deepEqual(seen, [N.ReleaseCredentialFile])
    })

    it('adds nothing when the credential file is absent, so Refresh answers not configured', () =>
    {
        assert.deepEqual(LiveLoopStack.ReleaseEnv({}, () => false), {})
    })

    it('leaves an explicitly set credential file alone, and treats a blank one as unset', () =>
    {
        assert.deepEqual(LiveLoopStack.ReleaseEnv({ [N.ReleaseCredentialEnvVar]: 'C:/elsewhere.json' }, () => true), {})
        assert.deepEqual(LiveLoopStack.ReleaseEnv({ [N.ReleaseCredentialEnvVar]: '' }, () => true), { [N.ReleaseCredentialEnvVar]: N.ReleaseCredentialFile })
    })
})

describe('LiveLoopStack.StopPlan', () =>
{
    it('stops the host agent first (by its pid alone), then the front and the edge, then the console, each by pid file, health URL and port', () =>
    {
        const N = LiveLoopStackNames
        assert.deepEqual(LiveLoopStack.StopPlan(), [
            { pidFile: join(N.StackDir, 'host-agent.pid') },
            { pidFile: join(N.StackDir, 'tls-front.pid'), port: 7003 },
            { pidFile: join(N.StackDir, 'edge.pid'), url: 'http://127.0.0.1:7001/healthz', port: 7001 },
            { pidFile: join(N.StackDir, 'control-plane.pid'), url: 'http://127.0.0.1:7000/api/ping', port: 7000 },
        ])
    })
})

describe('LiveLoopStack.HostOptions', () =>
{
    it('gives the dev host the stack folder, the console\'s files and the clients ledger\'s secret file, with the release credential when present', () =>
    {
        const options = LiveLoopStack.HostOptions('S:/data', 'S:/url', 'S:/op-pw', 'S:/ent', { PRAGMATIC_RELEASE_CREDENTIAL_FILE: 'C:/set.json' })
        assert.deepEqual(options, {
            StackDir: LiveLoopStackNames.StackDir, DataRoot: 'S:/data', DatabaseUrlFile: 'S:/url', OperatorEmail: 'op@t.io',
            OperatorPasswordFile: 'S:/op-pw', ConsoleEnv: { PRAGMATIC_ADMIN_ENTITLEMENTS_SECRET_FILE: 'S:/ent' },
            CustomerClientId: 'e2e-client', CustomerAdminSubject: 'e2e-customer-admin', CustomerAdminEmail: 'admin@e2e.test',
        })
    })
})

describe('LiveLoopStack Hosted wiring', () =>
{
    const Source = readFileSync(join(RepositoryRoots.OwnRoot, 'src', 'live-loop', 'live-loop-stack.ts'), 'utf8')
    const Code = Source.split('\n').filter(line => !line.trimStart().startsWith('*') && !line.trimStart().startsWith('/*') && !line.trimStart().startsWith('//')).join('\n')

    it('gets its hive from DevHost.Start and PlaceHive, and names the placement\'s cluster for down', () =>
    {
        assert.match(Code, /DevHost\.Start\(/)
        assert.match(Code, /\.PlaceHive\(/)
        assert.equal(LiveLoopStack.PlacementCluster(join(tmpdir(), 'no-such-stack.json')), undefined)
    })

    it('no longer imports or uses the co-hosted plane, the local kind cluster or the retired tenant-plane and kind modules', () =>
    {
        for (const retired of ['pragmatic-tenant-plane', 'LocalDevCluster', 'InClusterRegistry', 'NetPortProbe', 'KindCli(', 'platform-admin/src/kind', 'IdpContainerEnv', 'KindHostAlias', 'TenantPlaneTlsFront', 'pragmatic-e2e\'', 'kind-pragmatic-e2e', ':7100', 'TenantOwnerSession', 'agent-install'])
        {
            assert.ok(!Code.includes(retired), retired)
        }
    })

    it('deletes only the placement\'s own cluster at down: the exact name of the descriptor\'s placement', () =>
    {
        const dir = mkdtempSync(join(tmpdir(), 'stack-placement-'))
        try
        {
            const file = join(dir, 'stack.json')
            writeFileSync(file, JSON.stringify({ placementId: 'plc7' }))
            assert.equal(LiveLoopStack.PlacementCluster(file), DevHostNames.ClusterPrefix + 'plc7')
            writeFileSync(file, JSON.stringify({ hive: 'x' }))
            assert.equal(LiveLoopStack.PlacementCluster(file), undefined, 'an older descriptor without a placement names no cluster')
        }
        finally
        {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})

describe('LiveLoopStack.Redact', () =>
{
    it('replaces every held secret in any failure text (the per-run operator password, the owner one-time password)', () =>
    {
        const stack = new LiveLoopStack()
        stack.HoldSecret('per-run-operator')
        stack.HoldSecret('one-time')
        assert.equal(stack.Redact('login failed for per-run-operator, then one-time'), 'login failed for ***, then ***')
    })
})

describe('LiveLoopStack.IsStackFolder', () =>
{
    it('lets down delete the default stack folder, or a folder holding the marker up writes, and nothing else', () =>
    {
        const dir = mkdtempSync(join(tmpdir(), 'stack-marker-'))
        try
        {
            assert.equal(LiveLoopStack.IsStackFolder(LiveLoopStackNames.DefaultStackDir), true)
            assert.equal(LiveLoopStack.IsStackFolder(dir), false)
            writeFileSync(join(dir, '.pragmatic-e2e-stack'), 'x')
            assert.equal(LiveLoopStack.IsStackFolder(dir), true)
        }
        finally
        {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})

describe('LiveLoopStackNames.StackDirOf', () =>
{
    it('keeps the stack in ~/.pragmatic/e2e-stack by default, and a blank PRAGMATIC_E2E_STACK_DIR counts as unset', () =>
    {
        const home = join(homedir(), '.pragmatic', 'e2e-stack')
        assert.equal(LiveLoopStackNames.StackDirOf({}), home)
        assert.equal(LiveLoopStackNames.StackDirOf({ PRAGMATIC_E2E_STACK_DIR: '  ' }), home)
    })

    it('moves it to PRAGMATIC_E2E_STACK_DIR (resolved), e.g. a folder both WSL and Windows read', () =>
    {
        const dir = mkdtempSync(join(tmpdir(), 'stack-dir-'))
        try
        {
            assert.equal(LiveLoopStackNames.StackDirOf({ PRAGMATIC_E2E_STACK_DIR: dir }), resolve(dir))
        }
        finally
        {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})

describe('LiveLoopStack descriptor files', () =>
{
    const absolute = (dir: string): LiveLoopStackDescriptor => ({
        platformAddress: 'http://localhost:7000', tenantPlaneOrigin: 'https://console.example:28444', tenant: 'e2e', hive: 'hv1abc',
        kubeContext: 'kind-pragmatic-hosted-plc7', placementId: 'plc7', ownerEmail: 'owner@hive.example', ownerPasswordFile: join(dir, 'owner-password'),
        operatorEmail: 'op@t.io', operatorPasswordFile: join(dir, 'operator-password'),
        idpCaFile: join(dir, 'data', 'idp', 'e2e', 'tls', 'ca.crt'), idpCertFile: join(dir, 'data', 'idp', 'e2e', 'tls', 'server.crt'),
        idpLogin: 'browser', dataRoot: join(dir, 'data'), signIn: LiveLoopSignIn.Transitional,
    })
    const files = (dir: string): LiveLoopStackFiles => ({
        dataRoot: join(dir, 'data'), ownerPasswordFile: join(dir, 'owner-password'), operatorPasswordFile: join(dir, 'operator-password'),
        idpCaFile: join(dir, 'data', 'idp', 'e2e', 'tls', 'ca.crt'), idpCertFile: join(dir, 'data', 'idp', 'e2e', 'tls', 'server.crt'),
    })
    const realmIssuer = 'https://idp.example:28444/realms/e2e'
    const placement: LiveLoopStackPlacement = { hiveId: 'hv1abc', consoleOrigin: 'https://console.example:28444', kubeContext: 'kind-pragmatic-hosted-plc7', placementId: 'plc7', ownerEmail: 'owner@hive.example' }

    it('writes every file path relative to the stack folder with forward slashes, so Windows and WSL readers both resolve it', () =>
    {
        const dir = join(tmpdir(), 'stack')
        const portable = LiveLoopStack.Portable(absolute(dir), dir)
        assert.equal(portable.ownerPasswordFile, 'owner-password')
        assert.equal(portable.operatorPasswordFile, 'operator-password')
        assert.equal(portable.idpCaFile, 'data/idp/e2e/tls/ca.crt')
        assert.equal(portable.idpCertFile, 'data/idp/e2e/tls/server.crt')
        assert.equal(portable.dataRoot, 'data')
        assert.equal(portable.platformAddress, 'http://localhost:7000')
    })

    it('reads a written descriptor back with absolute paths beside the file it was read from', () =>
    {
        const dir = mkdtempSync(join(tmpdir(), 'stack-read-'))
        try
        {
            const file = join(dir, 'stack.json')
            writeFileSync(file, JSON.stringify(LiveLoopStack.Portable(absolute('/elsewhere'), '/elsewhere')))
            assert.deepEqual(LiveLoopStack.ReadDescriptor(file), absolute(dir))
        }
        finally
        {
            rmSync(dir, { recursive: true, force: true })
        }
    })

    it('a realm descriptor names the realm issuer and keeps its CA bundle path portable too', () =>
    {
        const dir = join(tmpdir(), 'stack')
        const realm: LiveLoopStackDescriptor = { ...absolute(dir), signIn: LiveLoopSignIn.Realm, realmIssuer, desktopCaFile: join(dir, 'desktop-ca.pem') }
        const portable = LiveLoopStack.Portable(realm, dir)
        assert.equal(portable.desktopCaFile, 'desktop-ca.pem')
        assert.equal(portable.realmIssuer, realmIssuer)
        assert.equal(portable.signIn, LiveLoopSignIn.Realm)
        assert.equal(LiveLoopStack.Portable(absolute(dir), dir).desktopCaFile, undefined, 'a transitional descriptor has none')
    })

    it('up\'s descriptor carries the sign-in mode, and the realm only in realm mode', () =>
    {
        const dir = join(tmpdir(), 'stack')
        const realm = { realmIssuer, desktopCaFile: join(dir, 'desktop-ca.pem') }
        const transitional = LiveLoopStack.Descriptor(files(dir), placement, LiveLoopSignIn.Transitional, realm)
        assert.deepEqual(transitional, absolute(dir), 'a transitional stack names no realm even when given one; the placed hive fills the hive, console origin and kube context')
        assert.deepEqual(LiveLoopStack.Descriptor(files(dir), placement, LiveLoopSignIn.Realm, realm), { ...transitional, signIn: LiveLoopSignIn.Realm, ...realm })
    })

    it('still reads an older descriptor whose paths are absolute', () =>
    {
        const dir = mkdtempSync(join(tmpdir(), 'stack-old-'))
        try
        {
            const file = join(dir, 'stack.json')
            const old = absolute(join(tmpdir(), 'other-stack'))
            writeFileSync(file, JSON.stringify(old))
            assert.deepEqual(LiveLoopStack.ReadDescriptor(file), old)
        }
        finally
        {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})

describe('LiveLoopStack.DownDockerSteps', () =>
{
    it('removes only the console Postgres (with its volume): there is no tenant IdP container in the Hosted stack', () =>
    {
        assert.deepEqual(LiveLoopStack.DownDockerSteps(), [['rm', '-f', '-v', 'pragmatic-e2e-postgres']])
    })
})
