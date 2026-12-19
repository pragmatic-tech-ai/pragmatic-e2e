/** Overall run outcome. */
export enum RunStatus
{
    Passed = 'passed',
    Failed = 'failed',
    Aborted = 'aborted',
    Error = 'error',
}

/** Outcome of one test. */
export enum TestStatus
{
    Passed = 'passed',
    Failed = 'failed',
    Skipped = 'skipped',
}

/** Isolation mode of a run (wired for real in later lanes). */
export enum RunMode
{
    Attach = 'attach',
    Ephemeral = 'ephemeral',
}

export interface TestResult
{
    name: string;
    status: TestStatus;
    durationMs: number;
    log: string;
    failure: string | null;
}

export interface RunCounts
{
    total: number;
    passed: number;
    failed: number;
    skipped: number;
}

/** The compact agent-facing summary, spec section 6.2. */
export interface RunResult
{
    schema: 1;
    runId: string;
    target: string;
    mode: RunMode;
    startedAt: string;
    endedAt: string;
    status: RunStatus;
    counts: RunCounts;
    tests: TestResult[];
}

/** Builds and validates result.json documents. */
export class ResultBuilder
{
    public static readonly SchemaVersion = 1;

    /** Tallies counts from the test results. */
    public static Count(tests: readonly TestResult[]): RunCounts
    {
        const of = (s: TestStatus): number => tests.filter((t) => t.status === s).length;
        return {
            total: tests.length,
            passed: of(TestStatus.Passed),
            failed: of(TestStatus.Failed),
            skipped: of(TestStatus.Skipped),
        };
    }

    /** Derives the run status: failed if any test failed, else passed. */
    public static DeriveStatus(tests: readonly TestResult[]): RunStatus
    {
        return tests.some((t) => t.status === TestStatus.Failed) ? RunStatus.Failed : RunStatus.Passed;
    }

    public static Build(
        runId: string,
        target: string,
        mode: RunMode,
        startedAt: Date,
        endedAt: Date,
        status: RunStatus,
        tests: TestResult[],
    ): RunResult
    {
        return {
            schema: ResultBuilder.SchemaVersion,
            runId,
            target,
            mode,
            startedAt: startedAt.toISOString(),
            endedAt: endedAt.toISOString(),
            status,
            counts: ResultBuilder.Count(tests),
            tests,
        };
    }

    /** Returns a list of schema violations; empty when the value is a valid result. */
    public static Validate(value: unknown): string[]
    {
        const errors: string[] = [];
        const r = value as Record<string, unknown> | null;
        if (typeof r !== 'object' || r === null)
        {
            return ['result is not an object'];
        }
        const expectedKeys = ['schema', 'runId', 'target', 'mode', 'startedAt', 'endedAt', 'status', 'counts', 'tests'];
        if (Object.keys(r).join() !== expectedKeys.join())
        {
            errors.push(`keys must be exactly: ${expectedKeys.join(',')}`);
        }
        if (r.schema !== ResultBuilder.SchemaVersion) errors.push('schema must be 1');
        for (const k of ['runId', 'target', 'startedAt', 'endedAt'])
        {
            if (typeof r[k] !== 'string') errors.push(`${k} must be a string`);
        }
        for (const k of ['startedAt', 'endedAt'])
        {
            if (typeof r[k] === 'string' && Number.isNaN(Date.parse(r[k] as string))) errors.push(`${k} must be ISO`);
        }
        if (!Object.values(RunMode).includes(r.mode as RunMode)) errors.push('mode invalid');
        if (!Object.values(RunStatus).includes(r.status as RunStatus)) errors.push('status invalid');
        const c = r.counts as Record<string, unknown> | undefined;
        for (const k of ['total', 'passed', 'failed', 'skipped'])
        {
            if (typeof c?.[k] !== 'number') errors.push(`counts.${k} must be a number`);
        }
        if (!Array.isArray(r.tests))
        {
            errors.push('tests must be an array');
        }
        else
        {
            r.tests.forEach((t: Record<string, unknown>, i: number) =>
            {
                if (typeof t.name !== 'string') errors.push(`tests[${i}].name`);
                if (!Object.values(TestStatus).includes(t.status as TestStatus)) errors.push(`tests[${i}].status`);
                if (typeof t.durationMs !== 'number') errors.push(`tests[${i}].durationMs`);
                if (typeof t.log !== 'string') errors.push(`tests[${i}].log`);
                if (t.failure !== null && typeof t.failure !== 'string') errors.push(`tests[${i}].failure`);
            });
        }
        return errors;
    }
}
