import { TestSuite } from '../runner/test-case.js';
import { SelfTestSuite } from './self-test-suite.js';

/** Looks up built-in suites by name. */
export class SuiteRegistry
{
    public static Find(name: string): TestSuite | undefined
    {
        return SuiteRegistry.All().find((s) => s.Name === name);
    }

    public static Names(): string[]
    {
        return SuiteRegistry.All().map((s) => s.Name);
    }

    private static All(): TestSuite[]
    {
        return [new SelfTestSuite()];
    }
}
