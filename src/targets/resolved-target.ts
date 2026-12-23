import { TargetProfile } from './target-profile.js';

/** Raised when a declared secret cannot be resolved from the environment. */
export class MissingSecretError extends Error
{
}

/**
 * A target profile with its secret references resolved, lazily, from the hive-local environment.
 * The profile holds only reference names (never values, enforced by the config validator); the
 * actual secret values live in the run environment under those names.
 */
export class ResolvedTarget
{
    public constructor(
        public readonly Profile: TargetProfile,
        private readonly env: NodeJS.ProcessEnv = process.env,
    )
    {
    }

    public get Name(): string
    {
        return this.Profile.name;
    }

    public get Tenant(): string
    {
        return this.Profile.tenant;
    }

    public get ConsoleApi(): string
    {
        return this.Profile.consoleApi;
    }

    public get GraphWs(): string
    {
        return this.Profile.graphWs;
    }

    /** Whether the profile declares a secret under this logical name. */
    public HasSecret(logicalName: string): boolean
    {
        return this.Profile.secrets[logicalName] !== undefined;
    }

    /** Resolves a logical secret name to its value from the environment; throws if unset. */
    public Secret(logicalName: string): string
    {
        const reference = this.Profile.secrets[logicalName];
        if (reference === undefined)
        {
            throw new MissingSecretError(`target '${this.Profile.name}' declares no secret '${logicalName}'`);
        }
        const value = this.env[reference];
        if (value === undefined || value === '')
        {
            throw new MissingSecretError(`secret '${logicalName}' (reference '${reference}') is not set in the environment`);
        }
        return value;
    }
}
