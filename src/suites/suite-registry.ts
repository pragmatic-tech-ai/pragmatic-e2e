import { TestSuite } from '../runner/test-case.js';
import { RunContext } from '../runs/run-context.js';
import { SelfTestSuite } from './self-test-suite.js';
import { FederatedLoginSuite } from './federated-login-suite.js';
import { GraphDataSuite } from './graph-data-suite.js';

/** A registered suite: its identity and a factory that builds it from the run context. */
export interface SuiteDescriptor
{
    Name: string;
    /** True when the suite acts on a target environment and so needs `--target`. */
    RequiresTarget: boolean;
    /** Builds the suite instance; may throw if the context lacks something the suite requires. */
    Create(context: RunContext): TestSuite;
}

/** Looks up registered suites by name. */
export class SuiteRegistry
{
    public static Find(name: string): SuiteDescriptor | undefined
    {
        return SuiteRegistry.All().find((s) => s.Name === name);
    }

    public static Names(): string[]
    {
        return SuiteRegistry.All().map((s) => s.Name);
    }

    private static All(): SuiteDescriptor[]
    {
        return [
            { Name: SelfTestSuite.SuiteName, RequiresTarget: false, Create: () => new SelfTestSuite() },
            { Name: FederatedLoginSuite.SuiteName, RequiresTarget: true, Create: (context) => FederatedLoginSuite.Create(context) },
            { Name: GraphDataSuite.SuiteName, RequiresTarget: true, Create: (context) => GraphDataSuite.Create(context) },
        ];
    }
}
