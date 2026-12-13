import { readFileSync } from 'node:fs'
import { ClientRuntime } from '../client/client-runtime.js'
import type { PlexusLegRunnerOptions } from '../client/plexus-leg-runner.js'
import type { ILoopApi } from '../server/loop-api.js'
import { LazyOwnerApi } from '../server/lazy-owner-api.js'
import { TenantApiLoopEnvironments, type ILoopEnvironments } from '../server/loop-environments.js'
import { AccountMinter, HttpAccountLogin, type IAccountMinter, TempSecretFiles, type IAccountLogin, type IMintLog } from '../server/account-minter.js'
import { Scenario, ServerRuntimeProvisioner, type ICredentialMinter, type IClientLauncher, type IEnvironmentReach, type IEnvironmentSeeder, type IScenarioProvisioner, type ProvisionedEnvironment } from '../scenario.js'
import type { BackendEnvironment } from './backend-provider.js'
import type { KindStackBackend } from './kind-stack-backend.js'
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

/** A composed scenario plus what must be closed after it (the owner's browser session, then the stack). */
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
 * The production composition for the kind backend: the stack's tenant owner drives the environments, the reach opens the
 * per-environment runtime endpoint, and the account minter signs the environment account in through that endpoint, so the
 * provisioner's handle carries `AppUrl`/`RuntimeWsUrl` and the credentials carry the account login and token.
 */
export class KindScenarioComposition
{
    private static readonly Utf8 = 'utf8'
    private static readonly Newlines = /[\r\n]+$/
    private static readonly Blank = ''

    /** Brings the stack up, reads its reach, and composes the real scenario (the controller's live entry point). */
    public static async Compose(backend: KindStackBackend, plexus: PlexusLegRunnerOptions): Promise<ComposedScenario>
    {
        const stack = await backend.Provision()
        try
        {
            const reach = await backend.ReadReach()
            return KindScenarioComposition.Build(stack, reach, ClientRuntime.ForPlexus(plexus), new CompositionSeams(), backend)
        }
        catch (error)
        {
            // The stack is already up: a failed composition must not orphan the cluster.
            await backend.Teardown().catch(() => undefined)
            throw error
        }
    }

    /** Wires the provisioner with reach AND accounts (the carry-forward: neither is optional on this path). */
    public static Build(stack: BackendEnvironment, reach: IEnvironmentReach, client: IClientLauncher, seams: CompositionSeams, backend?: KindStackBackend): ComposedScenario
    {
        const C = KindScenarioComposition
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
