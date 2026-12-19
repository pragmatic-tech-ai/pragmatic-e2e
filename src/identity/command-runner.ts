import { execFile } from 'node:child_process';

/** Outcome of one command. */
export interface CommandResult
{
    ExitCode: number;
    Stdout: string;
    Stderr: string;
}

/** Runs one command without a shell. Injected so container lifecycles can be tested against a fake. */
export interface CommandRunner
{
    Run(command: string, args: string[]): Promise<CommandResult>;
}

/** `execFile`-backed runner; a non-zero exit is returned, not thrown. */
export class ProcessCommandRunner implements CommandRunner
{
    private static readonly MaxBuffer = 16 * 1024 * 1024;

    public Run(command: string, args: string[]): Promise<CommandResult>
    {
        return new Promise((resolve) =>
        {
            execFile(command, args, { maxBuffer: ProcessCommandRunner.MaxBuffer }, (error, stdout, stderr) =>
            {
                const code = error === null ? 0 : (typeof error.code === 'number' ? error.code : 1);
                resolve({ ExitCode: code, Stdout: String(stdout), Stderr: String(stderr) });
            });
        });
    }
}
