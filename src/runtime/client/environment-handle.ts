/**
 * The client runtime's input contract: which environment to drive. The tenant console it signs in at, the tenant realm
 * issuer the console names, and the platform edge. It holds addresses only, never a secret.
 */
export class EnvironmentHandle
{
    private static readonly RealmsSegment = '/realms/'
    private static readonly BadIssuer = 'the realm issuer must be an https URL ending in /realms/<tenant>: '
    private static readonly HttpsProtocol = 'https:'
    private static readonly PathSeparator = '/'

    public constructor(
        /** The environment to select in Plexus's contribute targets. */
        public readonly Name: string,
        /** The tenant console's origin, with the port when it is not 443. */
        public readonly ConsoleUrl: string,
        /** The tenant realm's issuer, `https://<idp host>[:port]/realms/<tenant>`. */
        public readonly RealmIssuer: string,
        /** The platform edge Plexus is pointed at. */
        public readonly PlatformAddress: string)
    {
        this.Issuer()
    }

    public get ConsoleHost(): string
    {
        return new URL(this.ConsoleUrl).hostname
    }

    public get IdpHost(): string
    {
        return this.Issuer().hostname
    }

    public get Tenant(): string
    {
        const path = this.Issuer().pathname
        return path.slice(path.lastIndexOf(EnvironmentHandle.PathSeparator) + 1)
    }

    /** Whether the issuer names an explicit port (the customer idp advertises its realm endpoints on the console port). */
    public get IssuerCarriesPort(): boolean
    {
        return this.Issuer().port.length > 0
    }

    private Issuer(): URL
    {
        const url = new URL(this.RealmIssuer)
        if (url.protocol !== EnvironmentHandle.HttpsProtocol || !url.pathname.includes(EnvironmentHandle.RealmsSegment))
        {
            throw new Error(EnvironmentHandle.BadIssuer + this.RealmIssuer)
        }
        return url
    }
}
