import { BackendKind, BackendSelector } from './backend-select.js'

/**
 * The gate for live acceptance (they need a running kind stack and a Plexus checkout). A normal `npm test` has none of
 * these set, so the acceptance skips; the controller opts in on the hive with all three.
 */
export class LiveGate
{
    public static readonly LiveVar = 'E2E_LIVE'
    public static readonly PlexusRepoVar = 'PRAGMATIC_PLEXUS_REPO'
    private static readonly LiveOn = '1'
    private static readonly NotLive = 'live kind acceptance skipped: set E2E_LIVE=1, E2E_BACKEND=kind and PRAGMATIC_PLEXUS_REPO (the Plexus checkout) to run it'
    private static readonly Blank = ''

    /** A `test` skip reason, or false when the run is opted into the live kind backend. */
    public static SkipUnlessKind(env: NodeJS.ProcessEnv): string | false
    {
        const G = LiveGate
        const live = env[G.LiveVar]?.trim() === G.LiveOn
        const kind = env[BackendSelector.EnvVar]?.trim().toLowerCase() === BackendKind.Kind
        const repo = (env[G.PlexusRepoVar]?.trim() ?? G.Blank) !== G.Blank
        return live && kind && repo ? false : G.NotLive
    }
}
