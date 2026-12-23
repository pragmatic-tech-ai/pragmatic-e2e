import { HttpClient, HttpRequest, HttpResponse } from './http-client.js';
import { OAuthRequest } from './oauth-request.js';
import { IdTokenClaims, TokenClaims } from './token-claims.js';

/** A realm the client drives: its issuer base (no `/realms/...`) and realm id. */
export interface RealmEndpoint
{
    IssuerBase: string;
    Realm: string;
}

/** The confidential client the harness logs in through. */
export interface ClientCredentials
{
    ClientId: string;
    ClientSecret: string;
    RedirectUri: string;
}

/** A set of account credentials. */
export interface Credentials
{
    Email: string;
    Password: string;
}

/** Per-login options. */
export interface LoginOptions
{
    /** Force a delegating realm's local sign-in page (break-glass / local accounts) with the `pragmatic_local` marker. */
    LocalMarker?: boolean;
    Scopes?: string[];
}

/** A successful login: the tokens and the decoded id-token claims. */
export interface LoginResult
{
    IdToken: string;
    AccessToken: string;
    Claims: IdTokenClaims;
}

/** Drives code-driven logins (no browser). Implemented by `OidcLoginClient`; faked in tests. */
export interface LoginDriver
{
    /** Local password sign-in on a realm (the break-glass Owner on a delegating realm, or a parent-realm account). */
    LoginLocal(realm: RealmEndpoint, client: ClientCredentials, credentials: Credentials, options?: LoginOptions): Promise<LoginResult>;
    /** Brokered sign-in: into the tenant realm, which delegates to the parent whose local account holds the credentials. */
    LoginFederated(tenant: RealmEndpoint, client: ClientCredentials, credentials: Credentials, options?: LoginOptions): Promise<LoginResult>;
}

/** Raised when a login flow does not complete as the IdP contract expects. */
export class LoginError extends Error
{
}

/**
 * Drives the pragmatic-tenant-idp OIDC authorization-code flow end to end in process, no browser.
 *
 * Local path: POST `/realms/<realm>/login` (JSON, method `password`) returns a `redirect` string
 * carrying `?code=&state=`; the code is exchanged at the token endpoint. A delegating realm needs
 * the `pragmatic_local` marker in the authorize request to show its local page instead of jumping
 * to the parent.
 *
 * Federated path: GET the tenant authorize; the delegating realm 302s to the parent realm's login
 * page; POST the parent's local login; follow the `/broker/parent/callback` (carrying the
 * `idp_broker` cookie) to the client redirect_uri; exchange the tenant code. Claims come from the
 * raw id token.
 */
export class OidcLoginClient implements LoginDriver
{
    private static readonly LocalMarkerParam = 'pragmatic_local';
    private static readonly OpenIdScope = 'openid';
    private static readonly AuthorizePath = '/protocol/openid-connect/auth';
    private static readonly LoginPath = '/login';
    private static readonly TokenPath = '/protocol/openid-connect/token';
    private static readonly OkStatus = 200;
    private static readonly JsonType = 'application/json';
    private static readonly FormType = 'application/x-www-form-urlencoded';
    private static readonly PasswordMethod = 'password';
    private static readonly GrantAuthorizationCode = 'authorization_code';

    public constructor(private readonly http: HttpClient = new HttpClient())
    {
    }

    public async LoginLocal(realm: RealmEndpoint, client: ClientCredentials, credentials: Credentials, options: LoginOptions = {}): Promise<LoginResult>
    {
        const http = this.http.FreshSession();
        const oauth = new OAuthRequest();
        const query = OidcLoginClient.AuthorizeQuery(client, oauth, options, options.LocalMarker === true);
        const login = await http.Send(this.PasswordLogin(realm, query, credentials));
        const redirect = OidcLoginClient.RedirectFrom(login);
        const code = OidcLoginClient.CodeFrom(redirect, oauth.State);
        return this.Exchange(http, realm, client, oauth, code);
    }

    public async LoginFederated(tenant: RealmEndpoint, client: ClientCredentials, credentials: Credentials, options: LoginOptions = {}): Promise<LoginResult>
    {
        const http = this.http.FreshSession();
        const oauth = new OAuthRequest();
        const query = OidcLoginClient.AuthorizeQuery(client, oauth, options, false);
        // The delegating tenant realm redirects to the parent realm's login page; land on it (a 200).
        const landing = await http.FollowUntil({
            Method: 'GET',
            Url: `${OidcLoginClient.RealmPrefix(tenant)}${OidcLoginClient.AuthorizePath}?${query}`,
            Headers: { accept: 'text/html' },
        });
        if (HttpClient.IsRedirect(landing.Status))
        {
            throw new LoginError('federated login did not reach a parent login page');
        }
        // The landing URL is the parent realm's authorize; its query is the parent login flow's `request`.
        const parent = new URL(landing.Url);
        const parentQuery = parent.search.slice(1);
        const parentLoginUrl = `${parent.origin}${parent.pathname.replace(OidcLoginClient.AuthorizePath, OidcLoginClient.LoginPath)}`;
        const parentLogin = await http.Send(OidcLoginClient.PasswordLoginAt(parentLoginUrl, parent.origin, parentQuery, credentials));
        const callback = OidcLoginClient.RedirectFrom(parentLogin);
        // Follow the broker callback (carries the idp_broker cookie on the tenant host); stop at the client redirect_uri.
        const done = await http.FollowUntil({ Method: 'GET', Url: callback, Headers: { accept: 'text/html' } }, client.RedirectUri);
        const location = done.Headers['location'];
        if (!HttpClient.IsRedirect(done.Status) || location === undefined)
        {
            throw new LoginError('broker callback did not redirect to the client redirect_uri');
        }
        const code = OidcLoginClient.CodeFrom(location, oauth.State);
        return this.Exchange(http, tenant, client, oauth, code);
    }

    private PasswordLogin(realm: RealmEndpoint, query: string, credentials: Credentials): HttpRequest
    {
        return OidcLoginClient.PasswordLoginAt(`${OidcLoginClient.RealmPrefix(realm)}${OidcLoginClient.LoginPath}`, OidcLoginClient.Origin(realm.IssuerBase), query, credentials);
    }

    private static PasswordLoginAt(url: string, origin: string, query: string, credentials: Credentials): HttpRequest
    {
        return {
            Method: 'POST',
            Url: url,
            Headers: { 'content-type': OidcLoginClient.JsonType, accept: OidcLoginClient.JsonType, origin },
            Body: JSON.stringify({ request: query, method: OidcLoginClient.PasswordMethod, email: credentials.Email, password: credentials.Password }),
        };
    }

    private async Exchange(http: HttpClient, realm: RealmEndpoint, client: ClientCredentials, oauth: OAuthRequest, code: string): Promise<LoginResult>
    {
        const form = new URLSearchParams({
            grant_type: OidcLoginClient.GrantAuthorizationCode,
            code,
            redirect_uri: client.RedirectUri,
            code_verifier: oauth.CodeVerifier,
            client_id: client.ClientId,
            client_secret: client.ClientSecret,
        });
        const response = await http.Send({
            Method: 'POST',
            Url: `${OidcLoginClient.RealmPrefix(realm)}${OidcLoginClient.TokenPath}`,
            Headers: { 'content-type': OidcLoginClient.FormType, accept: OidcLoginClient.JsonType },
            Body: form.toString(),
        });
        if (response.Status !== OidcLoginClient.OkStatus)
        {
            throw new LoginError(`token exchange failed (${response.Status})${OidcLoginClient.ErrorSuffix(response.Body)}`);
        }
        const tokens = OidcLoginClient.ParseJson(response.Body) as { id_token?: string; access_token?: string };
        if (typeof tokens.id_token !== 'string')
        {
            throw new LoginError('token response carried no id_token');
        }
        const claims = TokenClaims.Decode(tokens.id_token);
        if (claims.nonce !== undefined && claims.nonce !== oauth.Nonce)
        {
            throw new LoginError('id token nonce does not match the request');
        }
        return { IdToken: tokens.id_token, AccessToken: tokens.access_token ?? '', Claims: claims };
    }

    private static AuthorizeQuery(client: ClientCredentials, oauth: OAuthRequest, options: LoginOptions, localMarker: boolean): string
    {
        const scopes = options.Scopes ?? [OidcLoginClient.OpenIdScope];
        const params = new URLSearchParams({
            response_type: 'code',
            client_id: client.ClientId,
            redirect_uri: client.RedirectUri,
            scope: scopes.join(' '),
            state: oauth.State,
            nonce: oauth.Nonce,
            code_challenge: oauth.CodeChallenge,
            code_challenge_method: 'S256',
        });
        if (localMarker)
        {
            params.set(OidcLoginClient.LocalMarkerParam, '');
        }
        return params.toString();
    }

    private static RedirectFrom(response: HttpResponse): string
    {
        if (response.Status !== OidcLoginClient.OkStatus)
        {
            throw new LoginError(`login failed (${response.Status})${OidcLoginClient.ErrorSuffix(response.Body)}`);
        }
        const parsed = OidcLoginClient.ParseJson(response.Body) as { redirect?: string };
        if (typeof parsed.redirect !== 'string')
        {
            throw new LoginError('login response carried no redirect');
        }
        return parsed.redirect;
    }

    private static CodeFrom(redirect: string, expectedState: string): string
    {
        const url = new URL(redirect);
        const error = url.searchParams.get('error');
        if (error !== null)
        {
            throw new LoginError(`authorization error: ${error}`);
        }
        const code = url.searchParams.get('code');
        const state = url.searchParams.get('state');
        if (code === null)
        {
            throw new LoginError('no authorization code in the redirect');
        }
        if (state !== expectedState)
        {
            throw new LoginError('state does not match the request (possible CSRF)');
        }
        return code;
    }

    private static ParseJson(body: string): Record<string, unknown>
    {
        try
        {
            const value = JSON.parse(body);
            return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
        }
        catch
        {
            throw new LoginError('response body was not valid JSON');
        }
    }

    private static ErrorSuffix(body: string): string
    {
        try
        {
            const value = JSON.parse(body) as { error?: unknown };
            return typeof value.error === 'string' ? `: ${value.error}` : '';
        }
        catch
        {
            return '';
        }
    }

    private static RealmPrefix(realm: RealmEndpoint): string
    {
        return `${realm.IssuerBase}/realms/${realm.Realm}`;
    }

    private static Origin(issuerBase: string): string
    {
        return new URL(issuerBase).origin;
    }
}
