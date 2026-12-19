import { ResolvedTarget } from '../targets/resolved-target.js';

/** What the runner hands a suite factory: the resolved run target (null when the suite needs none) and the run id. */
export interface RunContext
{
    Target: ResolvedTarget | null;
    RunId: string;
}
