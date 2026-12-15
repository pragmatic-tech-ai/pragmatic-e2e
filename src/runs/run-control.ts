import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RunDirectory } from './run-directory.js';
import { RunResult } from './result.js';

/** Outcome of a control request against a run directory. */
export enum ControlOutcome
{
    UnknownRun = 'unknown-run',
    Running = 'running',
    Finished = 'finished',
    StopRequested = 'stop-requested',
}

/** What `status` found: the outcome plus the result when finished. */
export interface RunStatusReport
{
    outcome: ControlOutcome;
    result?: RunResult;
}

/** Reads and controls a run from outside the runner process, via its run directory only. */
export class RunControl
{
    private static readonly RunIdPattern = /^\d{8}-\d{6}-[0-9a-f]{4}$/;

    public constructor(private readonly runsRoot: string)
    {
    }

    /** Finished when result.json exists, running when only the dir exists, else unknown. */
    public Status(runId: string): RunStatusReport
    {
        const dir = this.DirOf(runId);
        if (dir === undefined || !existsSync(dir))
        {
            return { outcome: ControlOutcome.UnknownRun };
        }
        const file = join(dir, RunDirectory.ResultFile);
        if (!existsSync(file))
        {
            return { outcome: ControlOutcome.Running };
        }
        return { outcome: ControlOutcome.Finished, result: JSON.parse(readFileSync(file, 'utf8')) as RunResult };
    }

    /** Drops the stop sentinel for a running run; a finished or unknown run is left untouched. */
    public RequestStop(runId: string): ControlOutcome
    {
        const status = this.Status(runId);
        if (status.outcome === ControlOutcome.Running)
        {
            writeFileSync(join(this.DirOf(runId)!, RunDirectory.StopFile), new Date().toISOString() + '\n', 'utf8');
            return ControlOutcome.StopRequested;
        }
        return status.outcome;
    }

    private DirOf(runId: string): string | undefined
    {
        return RunControl.RunIdPattern.test(runId) ? join(this.runsRoot, runId) : undefined;
    }
}
