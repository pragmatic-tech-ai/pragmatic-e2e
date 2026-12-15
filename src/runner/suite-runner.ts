import { RunDirectory } from '../runs/run-directory.js';
import { ResultBuilder, RunMode, RunResult, RunStatus, TestResult, TestStatus } from '../runs/result.js';
import { TestSuite } from './test-case.js';

/** Runs a suite sequentially inside a RunDirectory and writes result.json. */
export class SuiteRunner
{
    public static readonly DefaultTarget = 'unset';
    public static readonly DefaultMode = RunMode.Attach;

    public constructor(
        private readonly dir: RunDirectory,
        private readonly target: string = SuiteRunner.DefaultTarget,
        private readonly mode: RunMode = SuiteRunner.DefaultMode,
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
        let status: RunStatus;
        log.Info('run started', { suite: suite.Name, target: this.target, mode: this.mode });
        try
        {
            for (const test of suite.Tests())
            {
                tests.push(await this.RunTest(`${suite.Name}/${test.Name}`, test.Run.bind(test)));
            }
            status = ResultBuilder.DeriveStatus(tests);
        }
        catch (e)
        {
            log.Error('run error', { error: SuiteRunner.Describe(e) });
            status = RunStatus.Error;
        }
        log.Info('run finished', { status });
        const result = ResultBuilder.Build(this.dir.RunId, this.target, this.mode, startedAt, new Date(), status, tests);
        this.dir.WriteResult(result);
        return result;
    }

    private async RunTest(name: string, body: (l: ReturnType<RunDirectory['TestLogger']>) => Promise<void>): Promise<TestResult>
    {
        const tlog = this.dir.TestLogger(name);
        const t0 = Date.now();
        let status = TestStatus.Passed;
        let failure: string | null = null;
        tlog.Info('test started');
        try
        {
            await body(tlog);
        }
        catch (e)
        {
            status = TestStatus.Failed;
            failure = SuiteRunner.Describe(e);
            tlog.Error('test failed', { failure });
        }
        tlog.Info('test finished', { status });
        return { name, status, durationMs: Date.now() - t0, log: RunDirectory.TestLogName(name), failure };
    }

    private static Describe(e: unknown): string
    {
        return e instanceof Error ? e.message : String(e);
    }
}
