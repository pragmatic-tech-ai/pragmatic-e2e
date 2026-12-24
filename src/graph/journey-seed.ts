import { readFileSync } from 'node:fs';
import { SeedPackage } from './graph-client.js';

/** Raised when the autonomous e2e journey seed fixture is missing or malformed; surfaces as a suite-build refusal. */
export class JourneySeedError extends Error
{
}

/**
 * The compiled seed packages a autonomous e2e journey run contributes into its graph. These are compiled TODL packages (the
 * output env-server composes into the live read graph), so they are supplied as a fixture FILE rather than built
 * in the harness (which carries no TODL compiler). The hive run points `PRAGMATIC_E2E_JOURNEY_SEED_FILE` at a
 * captured fixture; `FromEnv` reads and validates it.
 */
export class JourneySeed
{
    public static readonly SeedFileEnvVar = 'PRAGMATIC_E2E_JOURNEY_SEED_FILE';

    /** Reads the seed packages from the fixture file named by the environment. Throws when unset, unreadable or malformed. */
    public static FromEnv(env: NodeJS.ProcessEnv = process.env): readonly SeedPackage[]
    {
        const path = env[JourneySeed.SeedFileEnvVar]?.trim() ?? '';
        if (path === '')
        {
            throw new JourneySeedError(`autonomous e2e journey seed fixture is not configured (set ${JourneySeed.SeedFileEnvVar})`);
        }
        let text: string;
        try
        {
            text = readFileSync(path, 'utf8');
        }
        catch (error)
        {
            throw new JourneySeedError(`autonomous e2e journey seed fixture ${path} is unreadable: ${error instanceof Error ? error.message : String(error)}`);
        }
        return JourneySeed.Parse(text);
    }

    /** Parses and validates a seed fixture: a non-empty JSON array of `{ id, version, modelJson }`. */
    public static Parse(text: string): readonly SeedPackage[]
    {
        let raw: unknown;
        try
        {
            raw = JSON.parse(text);
        }
        catch
        {
            throw new JourneySeedError('autonomous e2e journey seed fixture is not valid JSON');
        }
        if (!Array.isArray(raw) || raw.length === 0)
        {
            throw new JourneySeedError('autonomous e2e journey seed fixture must be a non-empty array of compiled packages');
        }
        return raw.map((entry, index) => JourneySeed.PackageOf(entry, index));
    }

    private static PackageOf(entry: unknown, index: number): SeedPackage
    {
        if (typeof entry !== 'object' || entry === null)
        {
            throw new JourneySeedError(`autonomous e2e journey seed package ${index} is not an object`);
        }
        const record = entry as Record<string, unknown>;
        const id = record['id'];
        const version = record['version'];
        const modelJson = record['modelJson'];
        if (typeof id !== 'string' || id === '' || typeof version !== 'string' || version === '' || typeof modelJson !== 'string' || modelJson === '')
        {
            throw new JourneySeedError(`autonomous e2e journey seed package ${index} needs non-empty string id, version and modelJson`);
        }
        return { Id: id, Version: version, ModelJson: modelJson };
    }
}
