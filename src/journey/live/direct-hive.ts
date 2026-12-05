import { createHash } from 'node:crypto'
import { RelayedHive } from './relayed-hive.js'

/**
 * A customer direct `hive-subdomain` hive's names and test addresses (C5.2 follow-up A): the console at
 * `<label>.hives.pragmatic-tech.ai` (and the sign-in service at `<label>-idp...`) are public DNS records the platform
 * re-points to the ingress address the hive's agent reports. The label is the tenant id, `-d`, and four hex characters
 * of the run id's digest, so it never equals the relayed path's label for the same run and tenant.
 */
export class DirectHive
{
    /** TEST-NET-3: the address typed at enrolment (the platform's first record). */
    public static readonly IngressAddress = '203.0.113.10'
    /** TEST-NET-3: the address the simulated load balancer re-provision reports. */
    public static readonly ReprovisionedAddress = '203.0.113.20'
    /** The Cloudflare zone holding the record; its authoritative servers are asked directly. */
    public static readonly Zone = 'pragmatic-tech.ai'
    private static readonly Digest = 'sha256'
    private static readonly Hex = 'hex'
    private static readonly SuffixLength = 4
    private static readonly Marker = '-d-'
    /** A DNS label that still fits `<label>-idp` in 63 characters. */
    private static readonly LabelPattern = /^[a-z0-9]([a-z0-9-]{0,57}[a-z0-9])?$/
    private static readonly BadLabel = 'the direct hive label is not one DNS label (59 characters at most): '

    public static LabelFor(runId: string, tenantId: string): string
    {
        const D = DirectHive
        const suffix = createHash(D.Digest).update(runId).digest(D.Hex).slice(0, D.SuffixLength)
        const label = tenantId + D.Marker + suffix
        if (!D.LabelPattern.test(label))
        {
            throw new Error(D.BadLabel + label)
        }
        return label
    }

    public static HostFor(label: string): string
    {
        return RelayedHive.HostFor(label)
    }

    public static IdpHostFor(label: string): string
    {
        return RelayedHive.IdpHostFor(label)
    }

    public static UrlFor(label: string): string
    {
        return RelayedHive.UrlFor(label)
    }
}
