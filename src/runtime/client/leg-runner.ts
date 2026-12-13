import type { JourneyContext } from '../../journey/journey-context.js'
import type { EnvironmentHandle } from './environment-handle.js'
import type { Credentials } from './credentials.js'

/** Runs the Plexus leg for a prepared context: the seam the client runtime's tests fake, the production default runs the real leg. */
export interface ILegRunner
{
    Run(env: EnvironmentHandle, context: JourneyContext, credentials: Credentials): Promise<void>
}
