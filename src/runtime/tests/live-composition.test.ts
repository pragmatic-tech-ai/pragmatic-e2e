import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BackendEnvironment } from '../backend/backend-provider.js'
import { AcceptanceComposition, CompositionSeams } from '../backend/acceptance-composition.js'
import { KindStackBackend, type IKindStack } from '../backend/kind-stack-backend.js'
import { PlexusLegRunnerOptions } from '../client/plexus-leg-runner.js'
import { Evidence, EvidenceFilter } from '../../journey/evidence.js'
import { LiveGate } from '../backend/live-gate.js'
import { Credentials } from '../client/credentials.js'
import { EnvironmentHandle } from '../client/environment-handle.js'
import { AuthorDeployLeg, LegDrivenSurface, ServedAppProofLeg, ServedAppTarget, type IServedAppBrowser } from '../client/plexus-legs.js'
import { AuthorDeployRequest, PlexusSession, ServedAppProofRequest } from '../client/plexus-session.js'
import { JourneyContext } from '../../journey/journey-context.js'
import { JourneyPath } from '../../journey/journey-path.js'
import { ProcessOptions, ProcessResult, type IProcessExecutor } from '../../journey/live/process-runner.js'
import type { IAccountLogin } from '../server/account-minter.js'
import type { ILoopEnvironments } from '../server/loop-environments.js'
import type { IClientLauncher, IEnvironmentReach, ScenarioSpec } from '../scenario.js'
import { EnvType, Template } from '../wire/wire-types.js'

class T
{
    public static readonly Issuer = 'https://idp-acme.hives.example.test/realms/acme'
    public static readonly ConsoleUrl = 'https://acme.hives.example.test:28444'
    public static readonly Edge = 'https://agent.example.test'
    public static readonly Origin = 'http://localhost:18100'
    public static readonly EnvId = 'env-id-1'
    public static readonly Token = 'bearer-token-xyz'
    public static readonly Value = 'hello from the tenant'
    public static readonly AppId = 'hello-app'
    public static readonly Spec: ScenarioSpec = { Name: 'journey', Template: Template.RuntimePostgres, Type: EnvType.Runtime }
}

class FakeEnvs implements ILoopEnvironments
{
    public Accounts: string[] = []
    public async Create(name: string): Promise<{ name: string; environmentId: string; status: string }> { return { name, environmentId: T.EnvId, status: 'running' } }
    public async Delete(): Promise<boolean> { return true }
    public async AdminCreateAccount(_n: string, p: { principalId: string }): Promise<void> { this.Accounts.push(p.principalId) }
    public async AdminGrantRole(): Promise<void> {}
    public async AdminGetSecurityModel(): Promise<undefined> { return undefined }
    public async AdminSetSecurityModel(): Promise<void> {}
    public async AdminGetSecurityCatalog(): Promise<never> { throw new Error('unused') }
    public async AdminListTeamMembers(): Promise<never> { throw new Error('unused') }
    public async AdminListSecurityChanges(): Promise<never> { throw new Error('unused') }
}

class FakeReach implements IEnvironmentReach
{
    public async Open(): Promise<string> { return T.Origin }
    public async Close(): Promise<void> {}
}

class FakeLogin implements IAccountLogin
{
    public async Login(): Promise<string> { return T.Token }
}

class FakeLauncher implements IClientLauncher
{
    public async LaunchAgainst(env: EnvironmentHandle): Promise<PlexusSession>
    {
        return new PlexusSession(env, new JourneyContext('x', JourneyPath.Hosted), new LegDrivenSurface(new AuthorDeployLeg('/plexus', new RecordingExecutor()), new ServedAppProofLeg(new FakeBrowser(T.Value))))
    }
}

class RecordingExecutor implements IProcessExecutor
{
    public Env: Readonly<Record<string, string | undefined>> | undefined
    public Cwd: string | undefined
    public constructor(private readonly code: number = 0) {}
    public async Execute(_p: string, _a: readonly string[], options: ProcessOptions | undefined): Promise<ProcessResult>
    {
        this.Env = options?.Env
        this.Cwd = options?.Cwd
        return new ProcessResult(this.code, '', '')
    }
}

class FakeBrowser implements IServedAppBrowser
{
    public Target: ServedAppTarget | undefined
    public constructor(private readonly text: string) {}
    public async RenderedText(target: ServedAppTarget): Promise<string>
    {
        this.Target = target
        return this.text
    }
}

class Files
{
    public readonly Folder = mkdtempSync(join(tmpdir(), 'live-comp-test-'))
    public readonly Password = join(this.Folder, 'pw')
    public readonly Ca = join(this.Folder, 'ca.pem')
    public readonly AccountPassword = join(this.Folder, 'acct-pw')
    public constructor()
    {
        writeFileSync(this.Password, 'owner-pw\n')
        writeFileSync(this.Ca, 'PEM')
        writeFileSync(this.AccountPassword, 'acct-secret\n')
    }
    public Stack(): BackendEnvironment
    {
        return { handle: new EnvironmentHandle('e2e', T.ConsoleUrl, T.Issuer, T.Edge), creds: new Credentials('owner@acme.test', this.Password, this.Ca) }
    }
    public Dispose(): void { rmSync(this.Folder, { recursive: true, force: true }) }
}

describe('kind scenario composition', () =>
{
    it('test_composition_wires_reach_and_accounts_into_the_provisioner', async () =>
    {
        const files = new Files()
        const envs = new FakeEnvs()
        try
        {
            const composed = AcceptanceComposition.Build(files.Stack(), new FakeReach(), new FakeLauncher(), new CompositionSeams(envs, new FakeLogin(), { Log: () => {} }))
            const provisioned = await composed.Provisioner.Provision(T.Spec)
            assert.equal(provisioned.Handle.AppUrl, T.Origin)
            assert.equal(provisioned.Handle.EnvironmentId, T.EnvId)
            assert.match(provisioned.Handle.RuntimeWsUrl, /environment=env-id-1/)
            assert.equal(readFileSync(provisioned.Credentials.AccountTokenFile, 'utf8'), T.Token)
            assert.match(provisioned.Credentials.AccountEmail, /@e2e\.test$/)
            assert.equal(envs.Accounts.length, 1)
            await composed.Provisioner.Teardown(T.Spec)
            assert.equal(existsSync(provisioned.Credentials.AccountTokenFile), false)
        }
        finally
        {
            files.Dispose()
        }
    })
})

describe('plexus legs', () =>
{
    const handle = (): EnvironmentHandle => new EnvironmentHandle('journey', T.ConsoleUrl, T.Issuer, T.Edge).WithEndpoint(T.Origin, 'ws://localhost:18100/?environment=' + T.EnvId)

    it('test_author_deploy_leg_passes_the_endpoint_and_app_to_the_plexus_spec', async () =>
    {
        const files = new Files()
        try
        {
            const executor = new RecordingExecutor()
            await new AuthorDeployLeg('/plexus', executor).Run(new AuthorDeployRequest(handle(), files.Stack().creds, T.AppId, T.Value))
            assert.equal(executor.Env?.PLEXUS_ACCEPTANCE_APP_ID, T.AppId)
            assert.equal(executor.Env?.PLEXUS_ACCEPTANCE_APP_URL, T.Origin)
            assert.equal(executor.Env?.PLEXUS_ACCEPTANCE_ENVIRONMENT_ID, T.EnvId)
            assert.equal(executor.Env?.PLEXUS_JOURNEY_ENVIRONMENT, 'journey')
            assert.match(executor.Cwd ?? '', /apps[\\/]plexus$/)
        }
        finally
        {
            files.Dispose()
        }
    })

    it('test_author_deploy_leg_failure_reports_the_code', async () =>
    {
        const files = new Files()
        try
        {
            await assert.rejects(new AuthorDeployLeg('/plexus', new RecordingExecutor(3)).Run(new AuthorDeployRequest(handle(), files.Stack().creds, T.AppId, T.Value)), /code 3/)
            await assert.rejects(new AuthorDeployLeg(undefined, new RecordingExecutor()).Run(new AuthorDeployRequest(handle(), files.Stack().creds, T.AppId, T.Value)), /PRAGMATIC_PLEXUS_REPO/)
        }
        finally
        {
            files.Dispose()
        }
    })

    it('test_served_app_proof_passes_when_the_value_renders_and_fails_otherwise', async () =>
    {
        const files = new Files()
        try
        {
            const creds = files.Stack().creds.WithAccount('acct@e2e.test', files.AccountPassword, '/tmp/token')
            const browser = new FakeBrowser('page: ' + T.Value)
            await new ServedAppProofLeg(browser).Run(new ServedAppProofRequest(handle(), creds, T.AppId, T.Value))
            assert.equal(browser.Target?.Password, 'acct-secret')
            assert.equal(browser.Target?.EnvironmentId, T.EnvId)
            assert.equal(browser.Target?.AppOrigin, T.Origin)
            await assert.rejects(new ServedAppProofLeg(new FakeBrowser('nothing here')).Run(new ServedAppProofRequest(handle(), creds, T.AppId, T.Value)), /did not render/)
        }
        finally
        {
            files.Dispose()
        }
    })
})

describe('live gate', () =>
{
    it('test_live_gate_skips_unless_all_three_are_set', () =>
    {
        assert.notEqual(LiveGate.SkipUnlessLive({}), false)
        assert.notEqual(LiveGate.SkipUnlessLive({ E2E_LIVE: '1', E2E_BACKEND: 'kind' }), false)
        assert.notEqual(LiveGate.SkipUnlessLive({ E2E_LIVE: '1', PRAGMATIC_PLEXUS_REPO: '/p' }), false)
        assert.notEqual(LiveGate.SkipUnlessLive({ E2E_LIVE: '1', E2E_BACKEND: 'bogus', PRAGMATIC_PLEXUS_REPO: '/p' }), false)
        assert.equal(LiveGate.SkipUnlessLive({ E2E_LIVE: '1', E2E_BACKEND: 'kind', PRAGMATIC_PLEXUS_REPO: '/p' }), false)
        assert.equal(LiveGate.SkipUnlessLive({ E2E_LIVE: '1', E2E_BACKEND: 'standing', PRAGMATIC_PLEXUS_REPO: '/p' }), false)
    })
})

describe('compose failure', () =>
{
    it('test_compose_tears_the_stack_down_when_build_throws', async () =>
    {
        const calls: string[] = []
        const stack: IKindStack = {
            Up: async () => { calls.push('up') },
            Down: async () => { calls.push('down') },
            ReadDescriptor: async () => ({ platformAddress: T.Edge, tenantPlaneOrigin: T.ConsoleUrl, ownerEmail: 'o@x.test', ownerPasswordFile: join(tmpdir(), 'no-such-dir-xyz', 'pw'), kubeContext: 'ctx', idpCaFile: '/ca', realmIssuer: T.Issuer }),
        }
        const options = new PlexusLegRunnerOptions('/plexus', new RecordingExecutor(), new Evidence(tmpdir(), new EvidenceFilter([], [])))
        await assert.rejects(AcceptanceComposition.Compose(new KindStackBackend(stack), process.env, options), /ENOENT/)
        assert.deepEqual(calls, ['up', 'down'])
    })
})
