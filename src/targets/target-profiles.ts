import { readFileSync } from 'node:fs';
import { TargetConfig, TargetProfile } from './target-profile.js';

/** Raised when the target config is malformed or carries a secret value. */
export class TargetConfigError extends Error
{
}

/** Loads and validates the checked-in target-profile config. */
export class TargetProfiles
{
    public static readonly DefaultPath = 'config/targets.json';
    private static readonly SecretRefPattern = /^[A-Z][A-Z0-9_]*$/;
    private static readonly WsPattern = /^wss?:\/\//;
    private static readonly HttpPattern = /^https?:\/\//;
    private static readonly TopKeys = ['allowedTargetTenants', 'staffTenants', 'profiles'];
    private static readonly ProfileKeys = ['name', 'tenant', 'environment', 'graphWs', 'consoleApi', 'secrets'];
    private static readonly SecretQueryPattern = /[?&](token|key|secret|password|sig)[^&]*=/i;

    private constructor(private readonly config: TargetConfig)
    {
    }

    public static Load(path: string = TargetProfiles.DefaultPath): TargetProfiles
    {
        let text: string;
        try
        {
            text = readFileSync(path, 'utf8');
        }
        catch (e)
        {
            throw new TargetConfigError(`cannot read target config '${path}': ${(e as Error).message}`);
        }
        return TargetProfiles.Parse(text);
    }

    public static Parse(text: string): TargetProfiles
    {
        let raw: unknown;
        try
        {
            raw = JSON.parse(text);
        }
        catch (e)
        {
            throw new TargetConfigError(`target config is not valid JSON: ${(e as Error).message}`);
        }
        const errors = TargetProfiles.Validate(raw);
        if (errors.length > 0)
        {
            throw new TargetConfigError(`invalid target config: ${errors.join('; ')}`);
        }
        return new TargetProfiles(raw as TargetConfig);
    }

    /** Returns schema violations; empty when valid. Never echoes offending secret values. */
    public static Validate(raw: unknown): string[]
    {
        const errors: string[] = [];
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
        {
            return ['config must be an object'];
        }
        const c = raw as Record<string, unknown>;
        TargetProfiles.CheckKeys(c, TargetProfiles.TopKeys, 'config', errors);
        for (const k of ['allowedTargetTenants', 'staffTenants'])
        {
            const v = c[k];
            if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || x === ''))
            {
                errors.push(`${k} must be an array of non-empty strings`);
            }
        }
        if (Array.isArray(c.staffTenants) && c.staffTenants.length === 0)
        {
            errors.push('staffTenants must not be empty (guard is fail-closed)');
        }
        if (!Array.isArray(c.profiles))
        {
            errors.push('profiles must be an array');
            return errors;
        }
        const names = new Set<string>();
        c.profiles.forEach((p: unknown, i: number) =>
        {
            const where = `profiles[${i}]`;
            if (typeof p !== 'object' || p === null || Array.isArray(p))
            {
                errors.push(`${where} must be an object`);
                return;
            }
            const o = p as Record<string, unknown>;
            TargetProfiles.CheckKeys(o, TargetProfiles.ProfileKeys, where, errors);
            for (const k of ['name', 'tenant', 'environment'])
            {
                if (typeof o[k] !== 'string' || o[k] === '') errors.push(`${where}.${k} must be a non-empty string`);
            }
            if (typeof o.name === 'string')
            {
                if (names.has(o.name)) errors.push(`${where}.name duplicates another profile`);
                names.add(o.name);
            }
            TargetProfiles.CheckUrl(o.graphWs, TargetProfiles.WsPattern, `${where}.graphWs`, errors);
            TargetProfiles.CheckUrl(o.consoleApi, TargetProfiles.HttpPattern, `${where}.consoleApi`, errors);
            const s = o.secrets;
            if (typeof s !== 'object' || s === null || Array.isArray(s))
            {
                errors.push(`${where}.secrets must be an object of name -> reference`);
                return;
            }
            for (const [k, v] of Object.entries(s))
            {
                if (typeof v !== 'string' || !TargetProfiles.SecretRefPattern.test(v))
                {
                    errors.push(`${where}.secrets.${k} must be a reference name (A-Z0-9_), not a secret value`);
                }
            }
        });
        return errors;
    }

    public get AllowedTargetTenants(): readonly string[]
    {
        return this.config.allowedTargetTenants;
    }

    public get StaffTenants(): readonly string[]
    {
        return this.config.staffTenants;
    }

    public Names(): string[]
    {
        return this.config.profiles.map((p) => p.name);
    }

    public Find(name: string): TargetProfile | undefined
    {
        return this.config.profiles.find((p) => p.name === name);
    }

    private static CheckKeys(o: Record<string, unknown>, allowed: string[], where: string, errors: string[]): void
    {
        for (const k of Object.keys(o))
        {
            if (!allowed.includes(k)) errors.push(`${where}: unknown key '${k}' (secrets belong in hive-local, referenced by name)`);
        }
        for (const k of allowed)
        {
            if (!(k in o)) errors.push(`${where}: missing key '${k}'`);
        }
    }

    private static CheckUrl(v: unknown, scheme: RegExp, where: string, errors: string[]): void
    {
        if (typeof v !== 'string' || !scheme.test(v))
        {
            errors.push(`${where} must be a URL with the expected scheme`);
            return;
        }
        let u: URL;
        try
        {
            u = new URL(v);
        }
        catch
        {
            errors.push(`${where} is not a valid URL`);
            return;
        }
        if (u.username !== '' || u.password !== '' || TargetProfiles.SecretQueryPattern.test(v))
        {
            errors.push(`${where} must not embed credentials`);
        }
    }
}
