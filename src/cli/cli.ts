import { join } from 'node:path';
import { SuiteRunner } from '../runner/suite-runner.js';
import { TestSuite } from '../runner/test-case.js';
import { RunDirectory } from '../runs/run-directory.js';
import { RunStatus } from '../runs/result.js';
import { RunContext } from '../runs/run-context.js';
import { ControlOutcome, RunControl } from '../runs/run-control.js';
import { SuiteRegistry } from '../suites/suite-registry.js';
import { StaffGuard } from '../targets/staff-guard.js';
import { TargetProfiles } from '../targets/target-profiles.js';
import { ResolvedTarget } from '../targets/resolved-target.js';

/** Command-line front end: `e2e run <suite>`; status/stop arrive in later lanes. */
export class Cli
{
    public static readonly RunsRoot = 'runs';
    private static readonly RefusedExit = 3;
    private static readonly TargetFlag = '--target';
    private static readonly Usage = 'usage: e2e run <suite> [--target <profile>] | e2e status <run-id> | e2e stop <run-id>';

    public constructor(
        private readonly out: (line: string) => void = (l) => console.log(l),
        private readonly runsRoot: string = Cli.RunsRoot,
        private readonly targetsPath: string = TargetProfiles.DefaultPath,
    )
    {
    }

    /** Executes a command; returns the process exit code. */
    public async Execute(args: string[]): Promise<number>
    {
        const [command, arg, ...rest] = args;
        switch (command)
        {
            case 'run':
                return this.Run(arg, Cli.TargetArg(rest));
            case 'status':
                return this.Status(arg);
            case 'stop':
                return this.Stop(arg);
            default:
                this.out(Cli.Usage);
                return 2;
        }
    }

    private async Run(suiteName: string | undefined, targetName: string | undefined): Promise<number>
    {
        const descriptor = suiteName ? SuiteRegistry.Find(suiteName) : undefined;
        if (!descriptor)
        {
            this.out(`unknown suite '${suiteName ?? ''}'; available: ${SuiteRegistry.Names().join(', ')}`);
            return 2;
        }
        const dir = RunDirectory.Create(this.runsRoot);
        if (targetName === undefined && descriptor.RequiresTarget)
        {
            return this.Refused(dir, new SuiteRunner(dir), `suite '${descriptor.Name}' requires ${Cli.TargetFlag} <profile>`);
        }
        let runner = new SuiteRunner(dir);
        let context: RunContext = { Target: null, RunId: dir.RunId };
        if (targetName !== undefined)
        {
            runner = new SuiteRunner(dir, targetName);
            try
            {
                // Guard runs BEFORE any suite executes; every failure path is a refusal (fail-closed).
                const profiles = TargetProfiles.Load(this.targetsPath);
                const profile = profiles.Find(targetName);
                StaffGuard.FromProfiles(profiles).CheckTarget(profile);
                context = { Target: new ResolvedTarget(profile!), RunId: dir.RunId };
            }
            catch (e)
            {
                return this.Refused(dir, runner, e instanceof Error ? e.message : String(e));
            }
        }
        let suite: TestSuite;
        try
        {
            suite = descriptor.Create(context);
        }
        catch (e)
        {
            return this.Refused(dir, runner, e instanceof Error ? e.message : String(e));
        }
        const result = await runner.Run(suite);
        this.out(`run id: ${dir.RunId}`);
        this.out(`result: ${join(dir.Path, RunDirectory.ResultFile)}`);
        this.out(`status: ${result.status}`);
        return result.status === RunStatus.Passed ? 0 : 1;
    }

    private Status(runId: string | undefined): number
    {
        const report = new RunControl(this.runsRoot).Status(runId ?? '');
        switch (report.outcome)
        {
            case ControlOutcome.Finished:
                this.out(JSON.stringify(report.result, null, 2));
                return 0;
            case ControlOutcome.Running:
                this.out('running');
                return 0;
            default:
                this.out(`unknown run '${runId ?? ''}'`);
                return 2;
        }
    }

    private Stop(runId: string | undefined): number
    {
        const outcome = new RunControl(this.runsRoot).RequestStop(runId ?? '');
        switch (outcome)
        {
            case ControlOutcome.StopRequested:
                this.out(`stop requested for ${runId}`);
                return 0;
            case ControlOutcome.Finished:
                this.out(`run ${runId} already finished; nothing to stop`);
                return 0;
            default:
                this.out(`unknown run '${runId ?? ''}'`);
                return 2;
        }
    }

    private Refused(dir: RunDirectory, runner: SuiteRunner, reason: string): number
    {
        runner.Refuse(reason);
        this.out(`refused: ${reason}`);
        this.out(`run id: ${dir.RunId}`);
        this.out(`result: ${join(dir.Path, RunDirectory.ResultFile)}`);
        this.out(`status: ${RunStatus.Error}`);
        return Cli.RefusedExit;
    }

    private static TargetArg(rest: string[]): string | undefined
    {
        const i = rest.indexOf(Cli.TargetFlag);
        return i >= 0 ? (rest[i + 1] ?? '') : undefined;
    }
}
