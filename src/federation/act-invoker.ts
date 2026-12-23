import { spawn } from 'node:child_process';

/** An action the console executed (2xx): the status and the action's response body (which may carry one-time secrets). */
export interface ActExecuted
{
    Status: number;
    Body: unknown;
}

/** Invokes one governed action. Implemented by `ProcessActInvoker`; faked in tests. */
export interface ActInvoker
{
    /** `body === undefined` sends no request body. Throws `ActInvocationError` unless the action was executed. */
    Invoke(area: string, verb: string, params: Record<string, string>, body: unknown): Promise<ActExecuted>;
}

/** The non-secret facts of a failed invocation. */
export interface ActFailure
{
    Action: string;
    Kind?: string | undefined;
    Reason?: string | undefined;
    Status?: number | undefined;
    ExitCode?: number | undefined;
}

/** Raised when an action was not executed. The message carries kind/reason/status/action ONLY — never a body. */
export class ActInvocationError extends Error
{
    public readonly Action: string;
    public readonly Kind: string | undefined;
    public readonly Status: number | undefined;

    public constructor(failure: ActFailure)
    {
        super(ActInvocationError.Describe(failure));
        this.name = 'ActInvocationError';
        this.Action = failure.Action;
        this.Kind = failure.Kind;
        this.Status = failure.Status;
    }

    private static Describe(failure: ActFailure): string
    {
        const parts = [`action '${failure.Action}' was not executed`];
        if (failure.Kind !== undefined)
        {
            parts.push(`kind=${failure.Kind}`);
        }
        if (failure.Reason !== undefined)
        {
            parts.push(`reason=${failure.Reason}`);
        }
        if (failure.Status !== undefined)
        {
            parts.push(`status=${failure.Status}`);
        }
        if (failure.ExitCode !== undefined)
        {
            parts.push(`exit=${failure.ExitCode}`);
        }
        return parts.join(' ');
    }
}

/**
 * The `pragmatic-act` CLI boundary: one subprocess per action, argv as an array (never a shell string), the request body
 * on stdin (it may carry a secret, so it never reaches argv), and the single JSON outcome read from stdout.
 */
export class ProcessActInvoker implements ActInvoker
{
    public static readonly DefaultTimeoutSeconds = 300;
    private static readonly Command = 'pragmatic-act';
    private static readonly ActionPrefix = 'platform';
    private static readonly ExecutedKind = 'executed';
    /** Extra time past the CLI's own `--timeout` before the child is killed. */
    private static readonly KillGraceSeconds = 30;
    /** The CLI prints no JSON for an unexpected console status (400/404/409/500), only this line on stderr. */
    private static readonly ConsoleStatusPattern = /unexpected console status (\d{3})/;

    public constructor(
        private readonly console: string,
        private readonly timeoutSeconds: number = ProcessActInvoker.DefaultTimeoutSeconds,
    )
    {
    }

    public static BuildArgs(console: string, area: string, verb: string, params: Record<string, string>, hasBody: boolean, timeoutSeconds: number): string[]
    {
        const args = [console, area, verb];
        for (const [key, value] of Object.entries(params))
        {
            args.push('--param', `${key}=${value}`);
        }
        if (hasBody)
        {
            args.push('--body-file', '-');
        }
        args.push('--wait', '--timeout', String(timeoutSeconds));
        return args;
    }

    /** Turns a finished CLI run into the executed result, or throws. Never copies stdout, stderr or a body into an error. */
    public static Interpret(area: string, verb: string, exitCode: number | undefined, stdout: string, stderr: string): ActExecuted
    {
        const action = `${ProcessActInvoker.ActionPrefix}.${area}.${verb}`;
        let parsed: unknown;
        try
        {
            parsed = JSON.parse(stdout);
        }
        catch
        {
            // The parser's own message quotes the input, so it is dropped rather than relayed.
            parsed = undefined;
        }
        if (typeof parsed !== 'object' || parsed === null)
        {
            const match = ProcessActInvoker.ConsoleStatusPattern.exec(stderr);
            throw new ActInvocationError({ Action: action, Status: match === null ? undefined : Number(match[1]), ExitCode: exitCode });
        }
        const outcome = parsed as Record<string, unknown>;
        const status = typeof outcome['status'] === 'number' ? outcome['status'] : undefined;
        if (outcome['kind'] !== ProcessActInvoker.ExecutedKind)
        {
            throw new ActInvocationError({
                Action: action,
                Kind: typeof outcome['kind'] === 'string' ? outcome['kind'] : undefined,
                Reason: typeof outcome['reason'] === 'string' ? outcome['reason'] : undefined,
                Status: status,
                ExitCode: exitCode,
            });
        }
        return { Status: status ?? 0, Body: outcome['body'] };
    }

    public Invoke(area: string, verb: string, params: Record<string, string>, body: unknown): Promise<ActExecuted>
    {
        const args = ProcessActInvoker.BuildArgs(this.console, area, verb, params, body !== undefined, this.timeoutSeconds);
        return new Promise((resolve, reject) =>
        {
            const child = spawn(ProcessActInvoker.Command, args, {
                stdio: ['pipe', 'pipe', 'pipe'],
                timeout: (this.timeoutSeconds + ProcessActInvoker.KillGraceSeconds) * 1000,
            });
            const stdout: Buffer[] = [];
            const stderr: Buffer[] = [];
            child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
            child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
            // A child that exits before reading stdin raises EPIPE here; the close handler reports the real failure.
            child.stdin.on('error', () => undefined);
            child.on('error', (error: NodeJS.ErrnoException) =>
            {
                reject(new ActInvocationError({ Action: `${ProcessActInvoker.ActionPrefix}.${area}.${verb}`, Reason: `cannot run ${ProcessActInvoker.Command} (${error.code ?? error.name})` }));
            });
            child.on('close', (code) =>
            {
                try
                {
                    resolve(ProcessActInvoker.Interpret(area, verb, code ?? undefined, Buffer.concat(stdout).toString('utf8'), Buffer.concat(stderr).toString('utf8')));
                }
                catch (e)
                {
                    reject(e);
                }
            });
            child.stdin.end(body === undefined ? '' : JSON.stringify(body));
        });
    }
}
