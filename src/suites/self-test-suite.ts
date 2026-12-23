import { TestCase, TestSuite } from '../runner/test-case.js';

/** Built-in fake suite proving the runner end to end: two trivial passing tests. */
export class SelfTestSuite implements TestSuite
{
    public static readonly SuiteName = 'self-test';
    public readonly Name = SelfTestSuite.SuiteName;
    public readonly RequiresTarget = false;

    public Tests(): TestCase[]
    {
        return [
            {
                Name: 'always-passes',
                Run: async (log) =>
                {
                    log.Info('nothing to do');
                },
            },
            {
                Name: 'passes-after-delay',
                Run: async (log) =>
                {
                    await new Promise((r) => setTimeout(r, 20));
                    log.Info('waited 20ms');
                },
            },
        ];
    }
}
