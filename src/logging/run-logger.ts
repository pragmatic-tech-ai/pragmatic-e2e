import { appendFileSync } from 'node:fs';

/** Severity of a log event; mirrors the platform's observability levels. */
export enum LogLevel
{
    Debug = 'debug',
    Info = 'info',
    Warn = 'warn',
    Error = 'error',
}

/** Structured fields attached to a log event. */
export type LogFields = Record<string, unknown>;

/** Writes one JSON line per event ({ts, level, message, ...fields}) to a file. */
export class RunLogger
{
    private static readonly Utf8 = 'utf8';

    public constructor(
        private readonly filePath: string,
        private readonly baseFields: LogFields = {},
        private readonly mirror?: RunLogger,
    )
    {
    }

    /** Returns a logger writing to its own file that also mirrors every event into this one. */
    public Child(filePath: string, fields: LogFields): RunLogger
    {
        return new RunLogger(filePath, { ...this.baseFields, ...fields }, this);
    }

    public Debug(message: string, fields: LogFields = {}): void
    {
        this.Write(LogLevel.Debug, message, fields);
    }

    public Info(message: string, fields: LogFields = {}): void
    {
        this.Write(LogLevel.Info, message, fields);
    }

    public Warn(message: string, fields: LogFields = {}): void
    {
        this.Write(LogLevel.Warn, message, fields);
    }

    public Error(message: string, fields: LogFields = {}): void
    {
        this.Write(LogLevel.Error, message, fields);
    }

    public Write(level: LogLevel, message: string, fields: LogFields = {}): void
    {
        const merged = { ...this.baseFields, ...fields };
        const event = { ts: new Date().toISOString(), level, message, ...merged };
        appendFileSync(this.filePath, JSON.stringify(event) + '\n', RunLogger.Utf8);
        if (this.mirror)
        {
            this.mirror.Write(level, message, merged);
        }
    }
}
