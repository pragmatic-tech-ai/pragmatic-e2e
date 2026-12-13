import type { JourneyContext } from '../../journey/journey-context.js'
import { JourneyKeys, JourneyState } from '../../journey/legs/journey-keys.js'
import type { EnvironmentHandle } from './environment-handle.js'

/** What a live Plexus window can be asked to do after sign-in (the surface the journey spec grows into). */
export interface IPlexusSurface
{
    OpenSolution(name: string): Promise<void>
    OpenGraph(): Promise<void>
}

/** The default surface: the journey spec drives sign-in and deploy as one run and has no post-sign-in driving yet. */
export class UndrivenSurface implements IPlexusSurface
{
    private static readonly NotDriven = 'the journey spec has no post-sign-in driver for: '
    private static readonly OpenSolutionAction = 'OpenSolution '
    private static readonly OpenGraphAction = 'OpenGraph'

    public async OpenSolution(name: string): Promise<void>
    {
        throw new Error(UndrivenSurface.NotDriven + UndrivenSurface.OpenSolutionAction + name)
    }

    public async OpenGraph(): Promise<void>
    {
        throw new Error(UndrivenSurface.NotDriven + UndrivenSurface.OpenGraphAction)
    }
}

/** A Plexus that has signed in against an environment: drive it further and read back what the journey recorded. */
export class PlexusSession
{
    private static readonly NotSignedIn = 'Plexus did not reach the signed-in state; recorded: '
    private static readonly WrongEnvironment = 'the session was launched for a different environment; recorded: '
    private static readonly Nothing = '(nothing)'

    public constructor(
        public readonly Environment: EnvironmentHandle,
        private readonly context: JourneyContext,
        private readonly surface: IPlexusSurface,
        private readonly closer?: () => Promise<void>)
    {
    }

    /** Releases whatever process the launch left running (the Plexus window); safe to call once the body is done. */
    public async Close(): Promise<void>
    {
        await this.closer?.()
    }

    public async OpenSolution(name: string): Promise<void>
    {
        await this.surface.OpenSolution(name)
    }

    public async OpenGraph(): Promise<void>
    {
        await this.surface.OpenGraph()
    }

    /** Read-back: throws unless Plexus signed in realm-native and deployed (the leg only records this after the spec passed). */
    public AssertSignedIn(): void
    {
        const state = this.context.Get(JourneyKeys.PlexusState)
        if (state !== JourneyState.PlexusSignedIn)
        {
            throw new Error(PlexusSession.NotSignedIn + (state ?? PlexusSession.Nothing))
        }
    }

    /**
     * Asserts only that the launch REQUESTED this environment and Plexus signed in; it does not prove which environment
     * Plexus selected (the leg never records that). The real selection read-back lands with the Task 7 spec work.
     */
    public AssertEnvironmentRequested(): void
    {
        this.AssertSignedIn()
        const recorded = this.context.Get(JourneyKeys.Environment)
        if (recorded !== this.Environment.Name)
        {
            throw new Error(PlexusSession.WrongEnvironment + (recorded ?? PlexusSession.Nothing))
        }
    }
}
