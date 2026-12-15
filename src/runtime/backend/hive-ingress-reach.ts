import type { IEnvironmentReach } from '../scenario.js'

/** The env-var names configuring the live-hive reach; all optional (each has a derived default). */
export class HiveIngressEnv
{
    /** Overrides the base domain; otherwise it is the standing console host minus its first label. */
    public static readonly BaseDomain = 'E2E_STANDING_BASE_DOMAIN'
}

/**
 * Reaches a created environment on a live, already-running hive through its real ingress. The hive host-routes a
 * per-environment origin `https://<environmentId>.<baseDomain>` (TLS-terminating at the ingress), so there is nothing to
 * stand up or tear down: `Open` composes the origin from the id and `Close` is a no-op. The hive's dev CA is trusted
 * process-wide through `NODE_EXTRA_CA_CERTS` (set by the run script), so no certificate is threaded here.
 */
export class HiveIngressReach implements IEnvironmentReach
{
    private static readonly HttpsPrefix = 'https://'
    private static readonly HostDotSeparator = '.'
    private static readonly LabelSeparator = '.'
    private static readonly EmptyBaseDomain = 'hive ingress reach: the base domain is empty (set E2E_STANDING_BASE_DOMAIN, or give a console url with a sub-domain host)'

    public constructor(private readonly baseDomain: string)
    {
        if (this.baseDomain.trim() === '')
        {
            throw new Error(HiveIngressReach.EmptyBaseDomain)
        }
    }

    /** The browser-facing origin of the environment; the id, not the name, keys the host (matches the tenant plane's `EnvBrowserHostOf`). */
    public async Open(_envName: string, environmentId: string): Promise<string>
    {
        return HiveIngressReach.HttpsPrefix + environmentId + HiveIngressReach.HostDotSeparator + this.baseDomain
    }

    /** Nothing was opened: the hive ingress is standing. */
    public async Close(_envName: string): Promise<void>
    {
    }

    /** The base domain `idp-<tenant>.<baseDomain>`/`<env>.<baseDomain>` chain to: the console host minus its first label. */
    public static BaseDomainOf(consoleUrl: string): string
    {
        const host = new URL(consoleUrl).hostname
        const dot = host.indexOf(HiveIngressReach.LabelSeparator)
        return dot < 0 ? '' : host.slice(dot + 1)
    }
}
