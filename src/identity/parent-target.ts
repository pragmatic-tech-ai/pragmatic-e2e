/**
 * Where a federation run's parent IdP lives: the coordinates the console's per-call parent target
 * (platform.provision.run / platform.org-operators.seed / .teardown) takes in place of the
 * control-plane environment. Field names mirror design section 10.2.
 */
export interface ParentTarget
{
    /** The parent IdP's admin API base URL (`/_admin/...`). */
    AdminUrl: string;
    /** The parent IdP's browser-facing issuer base (realms live under `<base>/realms/<realm>`). */
    PublicIssuerBase: string;
    /** PEM of the CA that signed the parent's TLS certificate. */
    CaPem: string;
    /** The parent's admin bearer token. A secret: only ever written to the 0600 target file. */
    AdminToken: string;
}

/** Raised when a parent target would reach the production parent IdP (or is malformed). */
export class ParentTargetRefusal extends Error
{
}

/**
 * Fail-closed guard: the harness never hands out, and never accepts, a parent target that is, or
 * sits under, the production IdP domain. A throwaway parent is addressed by localhost, a docker
 * host name or an e2e host, never by `*.pragmatic-tech.ai`.
 */
export class ParentTargetGuard
{
    /** The production IdP domain; the production parent is `login.pragmatic-tech.ai`. */
    public static readonly ProductionDomain = 'pragmatic-tech.ai';
    private static readonly HttpsProtocol = 'https:';

    /** Throws ParentTargetRefusal unless both URLs are https and neither host is the production domain or a subdomain. */
    public static Check(target: Pick<ParentTarget, 'AdminUrl' | 'PublicIssuerBase'>): void
    {
        ParentTargetGuard.CheckUrl(target.AdminUrl, 'AdminUrl');
        ParentTargetGuard.CheckUrl(target.PublicIssuerBase, 'PublicIssuerBase');
    }

    /** Throws ParentTargetRefusal when `url` is under the production domain (used for plan issuers too). */
    public static CheckUrl(url: string, field: string): void
    {
        let parsed: URL;
        try
        {
            parsed = new URL(url);
        }
        catch
        {
            throw new ParentTargetRefusal(`${field} is not a valid URL`);
        }
        if (parsed.protocol !== ParentTargetGuard.HttpsProtocol)
        {
            throw new ParentTargetRefusal(`${field} must be https`);
        }
        const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
        const domain = ParentTargetGuard.ProductionDomain;
        if (host === domain || host.endsWith(`.${domain}`))
        {
            throw new ParentTargetRefusal(`${field} points at the production domain (${domain}); a federation run must never write to the production parent IdP`);
        }
    }
}
