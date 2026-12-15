import type { Credentials } from './client/credentials.js'
import type { EnvironmentHandle } from './client/environment-handle.js'
import type { PlexusSession } from './client/plexus-session.js'
import type { ILoopEnvironments } from './server/loop-environments.js'
import { AccountKind, type IAccountMinter } from './server/account-minter.js'
import { RuntimeEndpoint } from './server/runtime-endpoint.js'
import type { EnvType, Template } from './wire/wire-types.js'

/** What a scenario provisions: the environment's identity (passed through to the client runtime via the handle). */
export interface ScenarioSpec
{
    Name: string
    Template: Template
    Type: EnvType
}

/** The server runtime's product: where the environment is and how to sign in to it. */
export interface ProvisionedEnvironment
{
    Handle: EnvironmentHandle
    Credentials: Credentials
}

/** The server side of a scenario: provision + seed + mint, and tear down. Teardown must delete only what this run created (never a pre-existing environment of the same name) and be safe when nothing was created. */
export interface IScenarioProvisioner
{
    Provision(spec: ScenarioSpec): Promise<ProvisionedEnvironment>
    Teardown(spec: ScenarioSpec): Promise<void>
}

/** The client side of a scenario: the part of `ClientRuntime` a scenario uses. */
export interface IClientLauncher
{
    LaunchAgainst(env: EnvironmentHandle, creds: Credentials): Promise<PlexusSession>
}

/** Seeds a created environment (agentic actions: seed content, grant realm access). */
export interface IEnvironmentSeeder
{
    Seed(name: string): Promise<void>
}

/** Mints the handle + credentials (private temp-file paths only) for a seeded environment. */
export interface ICredentialMinter
{
    Mint(name: string): Promise<ProvisionedEnvironment>
}

/** How a created environment's runtime is reached from this machine (structurally satisfied by `PortForwardLoopReach`). */
export interface IEnvironmentReach
{
    /**
     * The origin serving the environment. The kind backend returns a loopback port-forward (e.g. http://localhost:18100)
     * and ignores the id; a live-hive reach keys the host by the server-side `environmentId` (`https://<id>.<baseDomain>`).
     */
    Open(envName: string, environmentId: string): Promise<string>
    Close(envName: string): Promise<void>
}

/** Provisions through the server runtime's environment driver; seeding and minting are injected seams. */
export class ServerRuntimeProvisioner implements IScenarioProvisioner
{
    private static readonly NothingToDelete = 'teardown: environment was already gone: '
    private static readonly AlreadyProvisioned = 'provision: a previous provision has not been torn down: '
    private static readonly AccountsNeedReach = 'an account minter needs an environment reach: account login goes through the reach endpoint'
    private static readonly ReachCloseNote = 'teardown: reach close reported: '

    /** Non-fatal observations (e.g. a delete that found nothing). */
    public readonly Notes: string[] = []
    private created = false
    private reachOpen = false

    public constructor(
        private readonly environments: ILoopEnvironments,
        private readonly seeder: IEnvironmentSeeder,
        private readonly minter: ICredentialMinter,
        /** Opens the per-environment runtime endpoint; absent when the backend has no kube access (handle endpoint stays unset). */
        private readonly reach?: IEnvironmentReach,
        /** Mints the environment account's token (needs the reach's endpoint); absent -> credentials carry no account token. */
        private readonly accounts?: IAccountMinter)
    {
        if (accounts !== undefined && reach === undefined)
        {
            throw new Error(ServerRuntimeProvisioner.AccountsNeedReach)
        }
    }

    public async Provision(spec: ScenarioSpec): Promise<ProvisionedEnvironment>
    {
        if (this.created || this.reachOpen)
        {
            throw new Error(ServerRuntimeProvisioner.AlreadyProvisioned + spec.Name)
        }
        try
        {
            return await this.ProvisionCore(spec)
        }
        catch (error)
        {
            this.accounts?.Cleanup()
            throw error
        }
    }

    private async ProvisionCore(spec: ScenarioSpec): Promise<ProvisionedEnvironment>
    {
        const environment = await this.environments.Create(spec.Name, spec.Template, spec.Type)
        this.created = true
        let origin: string | undefined
        if (this.reach !== undefined)
        {
            this.reachOpen = true
            origin = await this.reach.Open(spec.Name, environment.environmentId)
        }
        await this.seeder.Seed(spec.Name)
        const minted = await this.minter.Mint(spec.Name)
        if (origin === undefined)
        {
            return minted
        }
        const handle = minted.Handle.WithEndpoint(origin, RuntimeEndpoint.WsUrlOf(origin, environment.environmentId))
        if (this.accounts === undefined)
        {
            return { Handle: handle, Credentials: minted.Credentials }
        }
        const account = await this.accounts.Mint(spec.Name, environment.environmentId, origin, AccountKind.Owner)
        return { Handle: handle, Credentials: minted.Credentials.WithAccount(account.Email, account.PasswordFile, account.TokenFile, account.PrincipalId) }
    }

    public async Teardown(spec: ScenarioSpec): Promise<void>
    {
        this.accounts?.Cleanup()
        if (!this.created)
        {
            return
        }
        this.created = false
        await this.CloseReach(spec.Name)
        if (!await this.environments.Delete(spec.Name))
        {
            this.Notes.push(ServerRuntimeProvisioner.NothingToDelete + spec.Name)
        }
    }

    /** Closes the reach once; a failure (typically "already closed") is a note, never an error. */
    private async CloseReach(name: string): Promise<void>
    {
        if (this.reach === undefined || !this.reachOpen)
        {
            return
        }
        this.reachOpen = false
        try
        {
            await this.reach.Close(name)
        }
        catch (error)
        {
            this.Notes.push(ServerRuntimeProvisioner.ReachCloseNote + (error instanceof Error ? error.message : String(error)))
        }
    }
}

/**
 * Composes the two runtimes: the server runtime provisions, seeds and mints; the client runtime drives Plexus against
 * the minted environment; the server runtime then tears it down, on success and on failure alike.
 */
export class Scenario
{
    public constructor(private readonly server: IScenarioProvisioner, private readonly client: IClientLauncher)
    {
    }

    public async Run<T>(spec: ScenarioSpec, body: (session: PlexusSession, provisioned: ProvisionedEnvironment) => Promise<T>): Promise<T>
    {
        let failed = false
        let session: PlexusSession | undefined
        try
        {
            const provisioned = await this.server.Provision(spec)
            session = await this.client.LaunchAgainst(provisioned.Handle, provisioned.Credentials)
            return await body(session, provisioned)
        }
        catch (error)
        {
            failed = true
            throw error
        }
        finally
        {
            // Close the client before its environment goes away; teardown runs even if close failed, and a cleanup
            // failure never masks an earlier error (the first cleanup failure surfaces when there was none).
            const closeFailure = await Scenario.Attempt(() => session?.Close() ?? Promise.resolve())
            const teardownFailure = await Scenario.Attempt(() => this.server.Teardown(spec))
            const cleanupFailure = closeFailure ?? teardownFailure
            if (!failed && cleanupFailure !== undefined)
            {
                throw cleanupFailure.Error
            }
        }
    }

    private static async Attempt(step: () => Promise<void>): Promise<{ Error: unknown } | undefined>
    {
        try
        {
            await step()
            return undefined
        }
        catch (error)
        {
            return { Error: error }
        }
    }
}
