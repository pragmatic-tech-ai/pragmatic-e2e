import { readFileSync } from 'node:fs'
import { ClientRuntime } from '../client/client-runtime.js'
import type { PlexusLegRunnerOptions } from '../client/plexus-leg-runner.js'
import type { ILoopApi } from '../server/loop-api.js'
import { LazyOwnerApi } from '../server/lazy-owner-api.js'
import { TenantApiLoopEnvironments, type ILoopEnvironments } from '../server/loop-environments.js'
import { AccountMinter, HttpAccountLogin, type IAccountMinter, TempSecretFiles, type IAccountLogin, type IMintLog } from '../server/account-minter.js'
import { Scenario, ServerRuntimeProvisioner, type ICredentialMinter, type IClientLauncher, type IEnvironmentReach, type IEnvironmentSeeder, type IScenarioProvisioner, type ProvisionedEnvironment } from '../scenario.js'
import type { BackendEnvironment, IBackendProvider } from './backend-provider.js'
import { KindStackBackend } from './kind-stack-backend.js'
import { HiveIngressEnv, HiveIngressReach } from './hive-ingress-reach.js'
import { EnvironmentHandle } from '../client/environment-handle.js'

/** Seeds nothing: the tenant owner who creates the environment already owns it, and the sp0 app brings its own content. */
export class NoSeedEnvironmentSeeder implements IEnvironmentSeeder
{
    public async Seed(_name: string): Promise<void>
    {
    }
}

/** Mints the handle + credentials for a created environment from the backend's stack (the owner's sign-in is the stack's). */
export class StackCredentialMinter implements ICredentialMinter
{
    public constructor(private readonly stack: BackendEnvironment)
    {
    }

    public async Mint(name: string): Promise<ProvisionedEnvironment>
    {
        const h = this.stack.handle
        return { Handle: new EnvironmentHandle(name, h.ConsoleUrl, h.RealmIssuer, h.PlatformAddress), Credentials: this.stack.creds }
    }
}

/** Non-secret mint notes to stderr. */
class StderrMintLog implements IMintLog
{
    public Log(message: string): void
    {
        process.stderr.write(message + '\n')
    }
}

/** A composed scenario plus what must be closed after it (the owner's browser session, then the backend). */
export class ComposedScenario
{
    public constructor(
        public readonly Scenario: Scenario,
        public readonly Provisioner: IScenarioProvisioner,
        private readonly closer: () => Promise<void>,
        /** The tenant-API environments the owner drives (security model, grants); for scenarios that configure roles live. */
        public readonly Environments: ILoopEnvironments | undefined = undefined,
        /** Mints further accounts (reader / ungranted) against the provisioned environment. */
        public readonly Accounts: IAccountMinter | undefined = undefined,
        /** The tenant owner's API session (drives deploy-token minting); absent when a test seam replaced the environments. */
        public readonly Owner: ILoopApi | undefined = undefined)
    {
    }

    public async Close(): Promise<void>
    {
        await this.closer()
    }
}

/** What a composition may replace (test seams); the defaults are the real tenant-API environments and bearer login. */
export class CompositionSeams
{
    public constructor(
        public readonly Environments: ILoopEnvironments | undefined = undefined,
        public readonly Login: IAccountLogin | undefined = undefined,
        public readonly Log: IMintLog | undefined = undefined)
    {
    }
}

/**
 * The production composition, backend-agnostic: the backend's tenant owner drives the environments, the reach opens the
 * per-environment runtime endpoint, and the account minter signs the environment account in through that endpoint, so the
 * provisioner's handle carries `AppUrl`/`RuntimeWsUrl` and the credentials carry the account login and token. The kind
 * backend port-forwards its cluster; the standing backend reaches a created environment on a live, already-running hive
 * through its ingress — no cluster is stood up and no hive is placed through the host agent.
 */
export class AcceptanceComposition
{
    private static readonly Utf8 = 'utf8'
    private static readonly Newlines = /[\r\n]+$/
    private static readonly Blank = ''

    /** Provisions the selected backend, derives its reach, and composes the real scenario (the run harness's entry point). */
    public static async Compose(backend: IBackendProvider, env: NodeJS.ProcessEnv, plexus: PlexusLegRunnerOptions): Promise<ComposedScenario>
    {
        const stack = await backend.Provision()
        try
        {
            const reach = await AcceptanceComposition.ReachFor(backend, stack, env)
            return AcceptanceComposition.Build(stack, reach, ClientRuntime.ForPlexus(plexus), new CompositionSeams(), backend)
        }
        catch (error)
        {
            // The backend is already provisioned: a failed composition must not orphan a cluster or a created environment.
            await backend.Teardown().catch(() => undefined)
            throw error
        }
    }

    /** The kind backend reads a port-forward reach from its cluster; the standing backend reaches the live hive's ingress by environment id. */
    private static async ReachFor(backend: IBackendProvider, stack: BackendEnvironment, env: NodeJS.ProcessEnv): Promise<IEnvironmentReach>
    {
        if (backend instanceof KindStackBackend)
        {
            return backend.ReadReach()
        }
        const baseDomain = env[HiveIngressEnv.BaseDomain]?.trim() || HiveIngressReach.BaseDomainOf(stack.handle.ConsoleUrl)
        return new HiveIngressReach(baseDomain)
    }

    /** Wires the provisioner with reach AND accounts (the carry-forward: neither is optional on this path). */
    public static Build(stack: BackendEnvironment, reach: IEnvironmentReach, client: IClientLauncher, seams: CompositionSeams, backend?: IBackendProvider): ComposedScenario
    {
        const C = AcceptanceComposition
        const owner = seams.Environments === undefined
            ? new LazyOwnerApi(stack.handle.ConsoleUrl, stack.creds.OwnerEmail, readFileSync(stack.creds.PasswordFile, C.Utf8).replace(C.Newlines, C.Blank))
            : undefined
        const environments = seams.Environments ?? new TenantApiLoopEnvironments(owner!)
        const accounts = new AccountMinter(environments, seams.Login ?? new HttpAccountLogin(), new TempSecretFiles(), seams.Log ?? new StderrMintLog())
        const provisioner = new ServerRuntimeProvisioner(environments, new NoSeedEnvironmentSeeder(), new StackCredentialMinter(stack), reach, accounts)
        return new ComposedScenario(new Scenario(provisioner, client), provisioner, async () =>
        {
            try
            {
                await owner?.Close()
            }
            finally
            {
                await backend?.Teardown()
            }
        }, environments, accounts, owner)
    }
}
