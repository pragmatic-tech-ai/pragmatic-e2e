import { RunDirectory } from '../runs/run-directory.js';
import { ResultBuilder, RunMode, RunResult, RunStatus, TestResult, TestStatus } from '../runs/result.js';
import { RunLogger } from '../logging/run-logger.js';
import { TestCase, TestSuite } from './test-case.js';

/** Run-level cleanup hook (baseline reset / env destroy in later lanes); the runner always calls it. */
export interface RunCleanup
{
    Cleanup(log: RunLogger): Promise<void>;
}

export interface SuiteRunnerOptions
{
    /** Default per-test timeout in ms. */
    DefaultTimeoutMs?: number;
    Cleanup?: RunCleanup;
}

/** Runs a suite sequentially inside a RunDirectory and writes result.json. */
export class SuiteRunner
{
    public static readonly DefaultTarget = 'unset';
    public static readonly DefaultTimeoutMs = 60_000;
    public static readonly DefaultMode = RunMode.Attach;

    public constructor(
        private readonly dir: RunDirectory,
        private readonly target: string = SuiteRunner.DefaultTarget,
        private readonly mode: RunMode = SuiteRunner.DefaultMode,
        private readonly options: SuiteRunnerOptions = {},
    )
    {
    }

    /** Records a refused/unstartable run: no tests execute, result.json has status `error`. */
    public Refuse(reason: string): RunResult
    {
        const now = new Date();
        this.dir.Logger.Error('run refused', { target: this.target, reason });
        const result = ResultBuilder.Build(this.dir.RunId, this.target, this.mode, now, now, RunStatus.Error, []);
        this.dir.WriteResult(result);
        return result;
    }

    public async Run(suite: TestSuite): Promise<RunResult>
    {
        const startedAt = new Date();
        const log = this.dir.Logger;
        const tests: TestResult[] = [];
        let status = RunStatus.Error;
        let aborted = false;
        log.Info('run started', { suite: suite.Name, target: this.target, mode: this.mode });
        try
        {
            await suite.Setup?.(log);
            const cases = suite.Tests();
            for (const test of cases)
            {
                const name = `${suite.Name}/${test.Name}`;
                if (aborted || this.dir.StopRequested())
                {
                    if (!aborted)
                    {
                        log.Warn('stop requested; not scheduling further tests');
                    }
                    aborted = true;
                    tests.push(this.Skipped(name));
                    continue;
                }
                const timeoutMs = test.TimeoutMs ?? suite.TestTimeoutMs ?? this.options.DefaultTimeoutMs ?? SuiteRunner.DefaultTimeoutMs;
                tests.push(await this.RunTest(name, test, timeoutMs));
            }
            status = aborted ? RunStatus.Aborted : ResultBuilder.DeriveStatus(tests);
        }
        catch (e)
        {
            log.Error('run error', { error: SuiteRunner.Describe(e) });
            status = RunStatus.Error;
        }
        finally
        {
            // The single teardown path: reached on pass, fail, abort and crash alike.
            if (!(await this.Teardown(suite)) && status !== RunStatus.Aborted)
            {
                status = RunStatus.Error;
            }
        }
        log.Info('run finished', { status });
        const result = ResultBuilder.Build(this.dir.RunId, this.target, this.mode, startedAt, new Date(), status, tests);
        this.dir.WriteResult(result);
        return result;
    }

    /** Suite teardown then the run-level cleanup hook; each is attempted even if the other throws. */
    private async Teardown(suite: TestSuite): Promise<boolean>
    {
        const log = this.dir.Logger;
        let ok = true;
        const steps: Array<[string, () => Promise<void> | undefined]> = [
            ['suite teardown', () => suite.Teardown?.(log)],
            ['run cleanup', () => this.options.Cleanup?.Cleanup(log)],
        ];
        for (const [label, step] of steps)
        {
            try
            {
                await step();
            }
            catch (e)
            {
                ok = false;
                log.Error(`${label} failed`, { error: SuiteRunner.Describe(e) });
            }
        }
        return ok;
    }

    private Skipped(name: string): TestResult
    {
        this.dir.TestLogger(name).Info('test skipped', { reason: 'stop requested' });
        return { name, status: TestStatus.Skipped, durationMs: 0, log: RunDirectory.TestLogName(name), failure: null };
    }

    private async RunTest(name: string, test: TestCase, timeoutMs: number): Promise<TestResult>
    {
        const tlog = this.dir.TestLogger(name);
        const t0 = Date.now();
        let status = TestStatus.Passed;
        let failure: string | null = null;
        tlog.Info('test started', { timeoutMs });
        try
        {
            await SuiteRunner.WithTimeout(async () =>
            {
                await test.Setup?.(tlog);
                await test.Run(tlog);
            }, timeoutMs);
        }
        catch (e)
        {
            status = TestStatus.Failed;
            failure = SuiteRunner.Describe(e);
            tlog.Error('test failed', { failure });
        }
        try
        {
            await SuiteRunner.WithTimeout(async () => { await test.Teardown?.(tlog); }, timeoutMs);
        }
        catch (e)
        {
            const msg = `teardown: ${SuiteRunner.Describe(e)}`;
            tlog.Error('test teardown failed', { failure: msg });
            status = TestStatus.Failed;
            failure = failure === null ? msg : `${failure}; ${msg}`;
        }
        tlog.Info('test finished', { status });
        return { name, status, durationMs: Date.now() - t0, log: RunDirectory.TestLogName(name), failure };
    }

    /** Rejects with a timeout error if `body` outlives `ms`. */
    private static async WithTimeout(body: () => Promise<void>, ms: number): Promise<void>
    {
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<never>((_, reject) =>
        {
            timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
        });
        try
        {
            await Promise.race([body(), timeout]);
        }
        finally
        {
            clearTimeout(timer);
        }
    }

    private static Describe(e: unknown): string
    {
        return e instanceof Error ? e.message : String(e);
    }
}
