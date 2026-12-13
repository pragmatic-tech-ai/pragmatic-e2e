import type { Credentials } from './client/credentials.js'
import type { EnvironmentHandle } from './client/environment-handle.js'
import type { PlexusSession } from './client/plexus-session.js'
import type { ILoopEnvironments } from './server/loop-environments.js'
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

/** The server side of a scenario: provision + seed + mint, and tear down. Teardown must be safe when nothing (or only part) was provisioned. */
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

/** Provisions through the server runtime's environment driver; seeding and minting are injected seams. */
export class ServerRuntimeProvisioner implements IScenarioProvisioner
{
    public constructor(
        private readonly environments: ILoopEnvironments,
        private readonly seeder: IEnvironmentSeeder,
        private readonly minter: ICredentialMinter)
    {
    }

    public async Provision(spec: ScenarioSpec): Promise<ProvisionedEnvironment>
    {
        await this.environments.Create(spec.Name, spec.Template, spec.Type)
        await this.seeder.Seed(spec.Name)
        return this.minter.Mint(spec.Name)
    }

    public async Teardown(spec: ScenarioSpec): Promise<void>
    {
        await this.environments.Delete(spec.Name)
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
        try
        {
            const provisioned = await this.server.Provision(spec)
            const session = await this.client.LaunchAgainst(provisioned.Handle, provisioned.Credentials)
            return await body(session, provisioned)
        }
        catch (error)
        {
            failed = true
            throw error
        }
        finally
        {
            try
            {
                await this.server.Teardown(spec)
            }
            catch (teardownError)
            {
                // A teardown failure must not mask the body's own error; with no earlier error it is the failure.
                if (!failed)
                {
                    throw teardownError
                }
            }
        }
    }
}
