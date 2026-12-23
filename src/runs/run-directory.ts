import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { RunLogger } from '../logging/run-logger.js';
import { ResultBuilder, RunResult } from './result.js';

/** Owns `runs/<run-id>/`: run.log, per-test logs and result.json. */
export class RunDirectory
{
    public static readonly RunLogFile = 'run.log';
    public static readonly ResultFile = 'result.json';
    public static readonly StopFile = 'stop';
    /** Lets the agent fix the run id so it matches a pre-seeded run-scoped operator group (approach (c)). */
    public static readonly RunIdEnvVar = 'PRAGMATIC_E2E_RUN_ID';
    private static readonly LogExtension = '.log';
    private static readonly RunIdPattern = /^[A-Za-z0-9._-]+$/;

    public readonly Path: string;
    public readonly Logger: RunLogger;

    private constructor(public readonly RunId: string, path: string)
    {
        this.Path = path;
        mkdirSync(path, { recursive: true });
        this.Logger = new RunLogger(join(path, RunDirectory.RunLogFile), { runId: RunId });
    }

    /** Creates a run directory under `root`, honouring an explicit run-id override from the environment. */
    public static Create(root: string, now: Date = new Date(), env: NodeJS.ProcessEnv = process.env): RunDirectory
    {
        const id = RunDirectory.RunIdFrom(env, now);
        return new RunDirectory(id, join(root, id));
    }

    /** An explicit, filesystem-safe run-id override from the environment, else a fresh generated id. */
    private static RunIdFrom(env: NodeJS.ProcessEnv, now: Date): string
    {
        const override = env[RunDirectory.RunIdEnvVar]?.trim() ?? '';
        if (override === '')
        {
            return RunDirectory.NewRunId(now);
        }
        if (!RunDirectory.RunIdPattern.test(override))
        {
            throw new Error(`invalid ${RunDirectory.RunIdEnvVar} '${override}': must match ${RunDirectory.RunIdPattern.source}`);
        }
        return override;
    }

    /** Run id = UTC `yyyymmdd-hhmmss-xxxx` (timestamp + short random). */
    public static NewRunId(now: Date): string
    {
        const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
        return `${stamp}-${randomBytes(2).toString('hex')}`;
    }

    /** Relative log path (as stored in result.json) for a test name like `suite/test`. */
    public static TestLogName(testName: string): string
    {
        return testName + RunDirectory.LogExtension;
    }

    /** Creates the per-test logger; its events are also mirrored into run.log. */
    public TestLogger(testName: string): RunLogger
    {
        const rel = RunDirectory.TestLogName(testName);
        const file = join(this.Path, rel);
        mkdirSync(dirname(file), { recursive: true });
        return this.Logger.Child(file, { test: testName });
    }

    /** True once `e2e stop` has dropped the stop sentinel into this run dir. */
    public StopRequested(): boolean
    {
        return existsSync(join(this.Path, RunDirectory.StopFile));
    }

    /** Validates and writes result.json; returns its path. */
    public WriteResult(result: RunResult): string
    {
        const errors = ResultBuilder.Validate(result);
        if (errors.length > 0)
        {
            throw new Error(`invalid result.json: ${errors.join('; ')}`);
        }
        const file = join(this.Path, RunDirectory.ResultFile);
        writeFileSync(file, JSON.stringify(result, null, 2) + '\n', 'utf8');
        return file;
    }
}
