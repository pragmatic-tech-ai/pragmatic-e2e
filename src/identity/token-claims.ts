/** The claims this harness reads from a realm id/access token. `raw` keeps the full payload. */
export interface IdTokenClaims
{
    iss?: string;
    sub?: string;
    aud?: string;
    email?: string;
    nonce?: string;
    /** Tenant realm roles (a string array); `admin` grants tenant administration. */
    roles: string[];
    /** Per-application roles: application name -> role names. */
    appRoles: Record<string, string[]>;
    /** Group paths from the account's realm groups or an upstream `groups` claim; empty when none. */
    groups: string[];
    /** The whole decoded payload, untouched, for diagnostics. */
    raw: Record<string, unknown>;
}

/** Raised when a token cannot be decoded into claims. */
export class TokenDecodeError extends Error
{
}

/**
 * Decodes and reads the claims of a realm token. The platform exposes no claims API, so the raw
 * JWT payload is the single source of truth: the role claim is `roles` (a string array; `admin`
 * for tenant administration), app roles are `app_roles` (app -> string array), and `groups` is a
 * string array present only when non-empty. See pragmatic-tenant-idp `realm-token-issuer.ts` and
 * pragmatic-identity `realm-role-claims.ts`; this mirrors the e2e ground truth in that repo.
 */
export class TokenClaims
{
    public static readonly AdminRole = 'admin';
    private static readonly SegmentCount = 3;
    private static readonly PayloadSegment = 1;

    /** Decodes a JWT by base64url-decoding its payload segment and JSON-parsing it. Signature is not verified. */
    public static Decode(jwt: string): IdTokenClaims
    {
        const parts = jwt.split('.');
        if (parts.length !== TokenClaims.SegmentCount)
        {
            throw new TokenDecodeError(`not a JWT: expected ${TokenClaims.SegmentCount} segments, got ${parts.length}`);
        }
        let payload: unknown;
        try
        {
            const json = Buffer.from(parts[TokenClaims.PayloadSegment]!, 'base64url').toString('utf8');
            payload = JSON.parse(json);
        }
        catch (e)
        {
            throw new TokenDecodeError(`token payload is not valid JSON: ${(e as Error).message}`);
        }
        if (typeof payload !== 'object' || payload === null || Array.isArray(payload))
        {
            throw new TokenDecodeError('token payload is not an object');
        }
        return TokenClaims.FromPayload(payload as Record<string, unknown>);
    }

    /** Projects a decoded JWT payload into the claims this harness asserts on. */
    public static FromPayload(payload: Record<string, unknown>): IdTokenClaims
    {
        return {
            iss: TokenClaims.AsString(payload.iss),
            sub: TokenClaims.AsString(payload.sub),
            aud: TokenClaims.AsString(payload.aud),
            email: TokenClaims.AsString(payload.email),
            nonce: TokenClaims.AsString(payload.nonce),
            roles: TokenClaims.AsStringArray(payload.roles),
            appRoles: TokenClaims.AsAppRoles(payload.app_roles),
            groups: TokenClaims.AsStringArray(payload.groups),
            raw: payload,
        };
    }

    /** Whether the token carries the tenant role `admin`. */
    public static HasAdmin(claims: IdTokenClaims): boolean
    {
        return claims.roles.includes(TokenClaims.AdminRole);
    }

    private static AsString(value: unknown): string | undefined
    {
        return typeof value === 'string' ? value : undefined;
    }

    private static AsStringArray(value: unknown): string[]
    {
        return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [];
    }

    private static AsAppRoles(value: unknown): Record<string, string[]>
    {
        const out: Record<string, string[]> = {};
        if (typeof value === 'object' && value !== null && !Array.isArray(value))
        {
            for (const [app, roles] of Object.entries(value as Record<string, unknown>))
            {
                out[app] = TokenClaims.AsStringArray(roles);
            }
        }
        return out;
    }
}
