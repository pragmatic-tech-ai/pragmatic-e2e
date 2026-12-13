import { randomBytes } from 'node:crypto'
import { JourneyContext } from '../../journey/journey-context.js'
import { JourneyPath } from '../../journey/journey-path.js'
import { JourneyKeys } from '../../journey/legs/journey-keys.js'
import type { Credentials } from './credentials.js'
import type { EnvironmentHandle } from './environment-handle.js'
import type { ILegRunner } from './leg-runner.js'
import { AuthorDeployLeg, LegDrivenSurface, PlaywrightServedAppBrowser, ServedAppProofLeg } from './plexus-legs.js'
import { PlexusLegRunner, type PlexusLegRunnerOptions } from './plexus-leg-runner.js'
import { PlexusSession, UndrivenSurface, type IPlexusSurface } from './plexus-session.js'

/**
 * The client test runtime: a facade over the journey subsystem. It launches the real Plexus against a provided
 * environment and credentials (no provisioning here; the server runtime provides those) and returns a session to
 * drive and assert.
 */
export class ClientRuntime
{
    private static readonly RunPrefix = 'client-'
    private static readonly RunIdBytes = 6

    public constructor(private readonly runner: ILegRunner, private readonly surface: IPlexusSurface = new UndrivenSurface())
    {
    }

    /** A runtime whose runner launches the real Plexus (Electron, under Xvfb on the hive) through the PlexusLeg. */
    public static ForPlexus(options: PlexusLegRunnerOptions): ClientRuntime
    {
        const surface = new LegDrivenSurface(new AuthorDeployLeg(options.PlexusRepo, options.Executor), new ServedAppProofLeg(new PlaywrightServedAppBrowser()))
        return new ClientRuntime(new PlexusLegRunner(options), surface)
    }

    public async LaunchAgainst(env: EnvironmentHandle, creds: Credentials): Promise<PlexusSession>
    {
        const context = new JourneyContext(ClientRuntime.RunPrefix + randomBytes(ClientRuntime.RunIdBytes).toString('hex'), JourneyPath.Hosted)
        context.Set(JourneyKeys.ConsoleUrl, env.ConsoleUrl)
        context.Set(JourneyKeys.ConsoleHost, env.ConsoleHost)
        context.Set(JourneyKeys.IdpHost, env.IdpHost)
        context.Set(JourneyKeys.Tenant, env.Tenant)
        context.Set(JourneyKeys.Environment, env.Name)
        await this.runner.Run(env, context, creds)
        return new PlexusSession(env, context, this.surface)
    }
}
