import { RunLogger } from '../logging/run-logger.js';

/** A single named test; throw to fail, return to pass. */
export interface TestCase
{
    Name: string;
    /** Per-test timeout override in ms; falls back to the suite, then the runner default. */
    TimeoutMs?: number;
    /** Runs before `Run`; a throw fails the test (its `Teardown` still runs). */
    Setup?(log: RunLogger): Promise<void>;
    Run(log: RunLogger): Promise<void>;
    /** Always runs after the test (pass, fail or timeout); a throw is logged and fails the test. */
    Teardown?(log: RunLogger): Promise<void>;
}

/** A named group of tests. Test names are reported as `<suite>/<test>`. */
export interface TestSuite
{
    Name: string;
    /** True when the suite acts on a target environment and so needs `--target`. */
    RequiresTarget?: boolean;
    /** Default per-test timeout in ms for this suite. */
    TestTimeoutMs?: number;
    /** Runs once before the first test; a throw errors the run (no tests run). */
    Setup?(log: RunLogger): Promise<void>;
    /** Runs once on every exit path: pass, fail, abort or crash. */
    Teardown?(log: RunLogger): Promise<void>;
    Tests(): TestCase[];
}
