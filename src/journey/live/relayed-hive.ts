import { createHash } from 'node:crypto'

/**
 * A customer relayed-hive-subdomain hive's public names (C5.2): the console at `<label>.hives.pragmatic-tech.ai` and
 * the realm sign-in service at `<label>-idp.hives.pragmatic-tech.ai`, both reached through the hive agent's own tunnel
 * to the frontdoor. The label is the path's tenant id plus four hex characters of the run id's digest, so a resumed run
 * names the same hive and no state is stored.
 */
export class RelayedHive
{
    public static readonly BaseDomain = 'hives.pragmatic-tech.ai'
    public static readonly StagingAcmeDirectory = 'https://acme-staging-v02.api.letsencrypt.org/directory'
    private static readonly Digest = 'sha256'
    private static readonly Hex = 'hex'
    private static readonly SuffixLength = 4
    private static readonly Dash = '-'
    private static readonly Dot = '.'
    private static readonly IdpSuffix = '-idp'
    private static readonly Scheme = 'https://'
    private static readonly Root = '/'
    /** A DNS label that still fits `<label>-idp` in 63 characters. */
    private static readonly LabelPattern = /^[a-z0-9]([a-z0-9-]{0,57}[a-z0-9])?$/
    private static readonly BadLabel = 'the relayed hive label is not one DNS label (59 characters at most): '

    public static LabelFor(runId: string, tenantId: string): string
    {
        const R = RelayedHive
        const suffix = createHash(R.Digest).update(runId).digest(R.Hex).slice(0, R.SuffixLength)
        const label = tenantId + R.Dash + suffix
        if (!R.LabelPattern.test(label))
        {
            throw new Error(R.BadLabel + label)
        }
        return label
    }

    public static HostFor(label: string): string
    {
        return label + RelayedHive.Dot + RelayedHive.BaseDomain
    }

    public static IdpHostFor(label: string): string
    {
        return label + RelayedHive.IdpSuffix + RelayedHive.Dot + RelayedHive.BaseDomain
    }

    public static UrlFor(label: string): string
    {
        return RelayedHive.Scheme + RelayedHive.HostFor(label) + RelayedHive.Root
    }
}
