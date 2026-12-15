import { RunLogger } from '../logging/run-logger.js';

/** A single named test; throw to fail, return to pass. */
export interface TestCase
{
    Name: string;
    Run(log: RunLogger): Promise<void>;
}

/** A named group of tests. Test names are reported as `<suite>/<test>`. */
export interface TestSuite
{
    Name: string;
    /** True when the suite acts on a target environment and so needs `--target`. */
    RequiresTarget?: boolean;
    Tests(): TestCase[];
}
