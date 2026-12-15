import { BackendKind, BackendSelector } from './backend-select.js'

/**
 * The gate for live acceptance: a run needs `E2E_LIVE=1`, a backend named explicitly (`E2E_BACKEND=kind|standing`), and
 * a Plexus checkout (`PRAGMATIC_PLEXUS_REPO`, the client runtime sp0 drives). A normal `npm test` sets none of
 * these, so the acceptance skips; the run script opts in. The selected backend validates its own further configuration
 * (the standing backend throws on a missing console url / credential file), so the gate only checks these three.
 */
export class LiveGate
{
    public static readonly LiveVar = 'E2E_LIVE'
    public static readonly PlexusRepoVar = 'PRAGMATIC_PLEXUS_REPO'
    private static readonly LiveOn = '1'
    private static readonly NotLive = 'live acceptance skipped: set E2E_LIVE=1, E2E_BACKEND=kind|standing and PRAGMATIC_PLEXUS_REPO (the Plexus checkout) to run it'
    private static readonly Blank = ''

    /** A `test` skip reason, or false when the run is opted into a live backend. */
    public static SkipUnlessLive(env: NodeJS.ProcessEnv): string | false
    {
        const G = LiveGate
        const live = env[G.LiveVar]?.trim() === G.LiveOn
        const repo = (env[G.PlexusRepoVar]?.trim() ?? G.Blank) !== G.Blank
        return live && repo && G.KnownBackend(env) ? false : G.NotLive
    }

    /** True when `E2E_BACKEND` explicitly names a live backend (a live run opts into one by name, never by default). */
    private static KnownBackend(env: NodeJS.ProcessEnv): boolean
    {
        const raw = env[BackendSelector.EnvVar]?.trim().toLowerCase() ?? LiveGate.Blank
        return raw === BackendKind.Kind || raw === BackendKind.Standing
    }
}
