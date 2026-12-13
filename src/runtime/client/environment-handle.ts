import { RuntimeEndpoint } from '../server/runtime-endpoint.js'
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
    private static readonly Unset = ''
    private static readonly NoAppUrl = 'this environment handle has no app url (no per-environment reach was opened for it)'
    private static readonly NoRuntimeWsUrl = 'this environment handle has no runtime websocket url (no per-environment reach was opened for it)'

    public constructor(
        /** The environment to select in Plexus's contribute targets. */
        public readonly Name: string,
        /** The tenant console's origin, with the port when it is not 443. */
        public readonly ConsoleUrl: string,
        /** The tenant realm's issuer, `https://<idp host>[:port]/realms/<tenant>`. */
        public readonly RealmIssuer: string,
        /** The platform edge Plexus is pointed at. */
        public readonly PlatformAddress: string,
        /** The per-environment runtime origin (where the deployed app is served); empty until a reach is opened. */
        private readonly appUrl: string = EnvironmentHandle.Unset,
        /** The per-environment runtime WebSocket (`ws[s]://host/?environment=<id>`); empty until a reach is opened. */
        private readonly runtimeWsUrl: string = EnvironmentHandle.Unset)
    {
        this.Issuer()
    }

    /** The deployed app's origin in this environment; throws when no reach was opened for the handle. */
    public get AppUrl(): string
    {
        if (this.appUrl === EnvironmentHandle.Unset)
        {
            throw new Error(EnvironmentHandle.NoAppUrl)
        }
        return this.appUrl
    }

    /** The environment's runtime WebSocket; throws when no reach was opened for the handle. */
    public get RuntimeWsUrl(): string
    {
        if (this.runtimeWsUrl === EnvironmentHandle.Unset)
        {
            throw new Error(EnvironmentHandle.NoRuntimeWsUrl)
        }
        return this.runtimeWsUrl
    }

    /** The environment's server-side id (what the served app's paths and logins are keyed by), read from the runtime websocket url. */
    public get EnvironmentId(): string
    {
        return new URL(this.RuntimeWsUrl).searchParams.get(RuntimeEndpoint.EnvironmentQueryKey) ?? EnvironmentHandle.Unset
    }

    /** The same handle plus its per-environment runtime endpoint. */
    public WithEndpoint(appUrl: string, runtimeWsUrl: string): EnvironmentHandle
    {
        return new EnvironmentHandle(this.Name, this.ConsoleUrl, this.RealmIssuer, this.PlatformAddress, appUrl, runtimeWsUrl)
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
