import { join } from 'node:path';
import { SuiteRunner } from '../runner/suite-runner.js';
import { RunDirectory } from '../runs/run-directory.js';
import { RunStatus } from '../runs/result.js';
import { SuiteRegistry } from '../suites/suite-registry.js';

/** Command-line front end: `e2e run <suite>`; status/stop arrive in later lanes. */
export class Cli
{
    public static readonly RunsRoot = 'runs';
    private static readonly NotImplemented = 'not yet implemented';
    private static readonly Usage = 'usage: e2e run <suite> | e2e status <run-id> | e2e stop <run-id>';

    public constructor(
        private readonly out: (line: string) => void = (l) => console.log(l),
        private readonly runsRoot: string = Cli.RunsRoot,
    )
    {
    }

    /** Executes a command; returns the process exit code. */
    public async Execute(args: string[]): Promise<number>
    {
        const [command, arg] = args;
        switch (command)
        {
            case 'run':
                return this.Run(arg);
            case 'status':
            case 'stop':
                this.out(`e2e ${command}: ${Cli.NotImplemented}`);
                return 2;
            default:
                this.out(Cli.Usage);
                return 2;
        }
    }

    private async Run(suiteName: string | undefined): Promise<number>
    {
        const suite = suiteName ? SuiteRegistry.Find(suiteName) : undefined;
        if (!suite)
        {
            this.out(`unknown suite '${suiteName ?? ''}'; available: ${SuiteRegistry.Names().join(', ')}`);
            return 2;
        }
        const dir = RunDirectory.Create(this.runsRoot);
        const result = await new SuiteRunner(dir).Run(suite);
        this.out(`run id: ${dir.RunId}`);
        this.out(`result: ${join(dir.Path, RunDirectory.ResultFile)}`);
        this.out(`status: ${result.status}`);
        return result.status === RunStatus.Passed ? 0 : 1;
    }
}
