import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { HttpClient, HttpRequest, HttpResponse, HttpTransport } from '../http-client.js';
import { ClientCredentials, LoginError, OidcLoginClient, RealmEndpoint } from '../oidc-login-client.js';

interface Account { roles: string[]; groups: string[]; }

/**
 * A transport double modelling pragmatic-tenant-idp's documented OIDC surface: the local password
 * path (POST /login -> redirect JSON -> token), and the delegating-realm broker dance (tenant auth
 * 302 -> parent login page -> parent login -> /broker/parent/callback -> client redirect_uri). It
 * enforces the idp_broker cookie on the callback, so a passing federated login proves the client
 * carried the cookie across hosts.
 */
class ScriptedIdp implements HttpTransport
{
    private readonly flows = new Map<string, { tenantState: string; tenantNonce: string; clientRedirect: string }>();
    private readonly parentCodes = new Map<string, string>();
    private readonly codes = new Map<string, { nonce: string; email: string }>();

    public constructor(
        private readonly tenantBase: string,
        private readonly tenantRealm: string,
        private readonly parentBase: string,
        private readonly parentRealm: string,
        private readonly accounts: Map<string, Account>,
    )
    {
    }

    public async Send(request: HttpRequest): Promise<HttpResponse>
    {
        const url = new URL(request.Url);
        const path = url.pathname;
        if (request.Method === 'GET' && path === `/realms/${this.tenantRealm}/protocol/openid-connect/auth`)
        {
            return this.TenantAuth(url);
        }
        if (request.Method === 'GET' && path === `/realms/${this.parentRealm}/protocol/openid-connect/auth`)
        {
            return this.Ok(request.Url, '<html>parent login page</html>', 'text/html');
        }
        if (request.Method === 'GET' && path === `/realms/${this.tenantRealm}/broker/parent/callback`)
        {
            return this.BrokerCallback(url, request);
        }
        if (request.Method === 'POST' && path.endsWith('/login'))
        {
            return this.Login(request);
        }
        if (request.Method === 'POST' && path.endsWith('/protocol/openid-connect/token'))
        {
            return this.Token(request);
        }
        return this.Json(request.Url, 404, { error: 'not_found', path });
    }

    private TenantAuth(url: URL): HttpResponse
    {
        const tenantState = url.searchParams.get('state') ?? '';
        const tenantNonce = url.searchParams.get('nonce') ?? '';
        const clientRedirect = url.searchParams.get('redirect_uri') ?? '';
        const parentState = ScriptedIdp.Id();
        this.flows.set(parentState, { tenantState, tenantNonce, clientRedirect });
        const callback = `${this.tenantBase}/realms/${this.tenantRealm}/broker/parent/callback`;
        const parentQuery = new URLSearchParams({
            response_type: 'code', client_id: 'broker-client', redirect_uri: callback,
            scope: 'openid', state: parentState, nonce: ScriptedIdp.Id(),
            code_challenge: 'x', code_challenge_method: 'S256',
        });
        const location = `${this.parentBase}/realms/${this.parentRealm}/protocol/openid-connect/auth?${parentQuery.toString()}`;
        return {
            Status: 302, Headers: { location }, Url: `${this.tenantBase}/realms/${this.tenantRealm}/protocol/openid-connect/auth`,
            SetCookies: ['idp_broker=cookie1; HttpOnly; SameSite=Lax; Path=/realms/'], Body: '',
        };
    }

    private Login(request: HttpRequest): HttpResponse
    {
        const body = JSON.parse(request.Body ?? '{}') as { request?: string; email?: string };
        const query = new URLSearchParams(body.request ?? '');
        const email = body.email ?? '';
        if (!this.accounts.has(email))
        {
            return this.Json(request.Url, 401, { error: 'invalid_credentials' });
        }
        const redirectUri = query.get('redirect_uri') ?? '';
        const state = query.get('state') ?? '';
        const nonce = query.get('nonce') ?? '';
        const code = ScriptedIdp.Id();
        // When redirect_uri is the broker callback, this is the parent leg: remember the account by code.
        if (redirectUri.includes('/broker/parent/callback'))
        {
            this.parentCodes.set(code, email);
        }
        else
        {
            this.codes.set(code, { nonce, email });
        }
        return this.Json(request.Url, 200, { redirect: `${redirectUri}?code=${code}&state=${state}` });
    }

    private BrokerCallback(url: URL, request: HttpRequest): HttpResponse
    {
        if (!(request.Headers.cookie ?? '').includes('idp_broker='))
        {
            return this.Json(request.Url, 401, { error: 'missing_broker_binding' });
        }
        const parentCode = url.searchParams.get('code') ?? '';
        const parentState = url.searchParams.get('state') ?? '';
        const flow = this.flows.get(parentState);
        const email = this.parentCodes.get(parentCode);
        if (flow === undefined || email === undefined)
        {
            return this.Json(request.Url, 401, { error: 'unknown_broker_flow' });
        }
        const tenantCode = ScriptedIdp.Id();
        this.codes.set(tenantCode, { nonce: flow.tenantNonce, email });
        const location = `${flow.clientRedirect}?code=${tenantCode}&state=${flow.tenantState}`;
        return { Status: 302, Headers: { location }, Url: request.Url, SetCookies: ['sso=session1; HttpOnly'], Body: '' };
    }

    private Token(request: HttpRequest): HttpResponse
    {
        const form = new URLSearchParams(request.Body ?? '');
        const code = form.get('code') ?? '';
        const issued = this.codes.get(code);
        if (issued === undefined)
        {
            return this.Json(request.Url, 400, { error: 'invalid_grant' });
        }
        const account = this.accounts.get(issued.email)!;
        const payload: Record<string, unknown> = {
            iss: `${this.tenantBase}/realms/${this.tenantRealm}`, sub: issued.email, aud: form.get('client_id'),
            nonce: issued.nonce, email: issued.email, roles: account.roles, app_roles: {},
        };
        if (account.groups.length > 0)
        {
            payload.groups = account.groups;
        }
        return this.Json(request.Url, 200, {
            id_token: ScriptedIdp.Jwt(payload), access_token: ScriptedIdp.Jwt(payload), token_type: 'Bearer', expires_in: 300,
        });
    }

    private Ok(requestUrl: string, body: string, type: string): HttpResponse
    {
        return { Status: 200, Headers: { 'content-type': type }, Url: requestUrl, SetCookies: [], Body: body };
    }

    private Json(requestUrl: string, status: number, body: unknown): HttpResponse
    {
        return { Status: status, Headers: { 'content-type': 'application/json' }, Url: requestUrl, SetCookies: [], Body: JSON.stringify(body) };
    }

    private static Id(): string
    {
        return randomBytes(8).toString('hex');
    }

    private static Jwt(payload: Record<string, unknown>): string
    {
        return `aGVhZGVy.${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}.c2ln`;
    }
}

const tenant: RealmEndpoint = { IssuerBase: 'https://idp.tenant.test', Realm: 'tenant-1' };
const parent: RealmEndpoint = { IssuerBase: 'https://login.pragmatic.test', Realm: 'org-pragmatic' };
const client: ClientCredentials = { ClientId: 'console', ClientSecret: 'secret', RedirectUri: 'https://console.tenant.test/callback' };

function clientFor(accounts: Map<string, Account>): OidcLoginClient
{
    const idp = new ScriptedIdp(tenant.IssuerBase, tenant.Realm, parent.IssuerBase, parent.Realm, accounts);
    return new OidcLoginClient(new HttpClient(idp));
}

describe('OidcLoginClient', () =>
{
    it('federated login: an operator in the group lands with admin and carries the group claim', async () =>
    {
        const login = clientFor(new Map([['op@x', { roles: ['admin'], groups: ['/e2e-operators-run1'] }]]));
        const result = await login.LoginFederated(tenant, client, { Email: 'op@x', Password: 'pw' });
        assert.deepEqual(result.Claims.roles, ['admin']);
        assert.deepEqual(result.Claims.groups, ['/e2e-operators-run1']);
        assert.equal(result.Claims.email, 'op@x');
        assert.ok(result.IdToken.length > 0);
    });

    it('federated login: a principal in no group signs in with no admin and no groups claim', async () =>
    {
        const login = clientFor(new Map([['plain@x', { roles: [], groups: [] }]]));
        const result = await login.LoginFederated(tenant, client, { Email: 'plain@x', Password: 'pw' });
        assert.deepEqual(result.Claims.roles, []);
        assert.deepEqual(result.Claims.groups, []);
    });

    it('local login (break-glass, local marker) completes and returns admin', async () =>
    {
        const login = clientFor(new Map([['owner@x', { roles: ['admin'], groups: [] }]]));
        const result = await login.LoginLocal(tenant, client, { Email: 'owner@x', Password: 'pw' }, { LocalMarker: true });
        assert.deepEqual(result.Claims.roles, ['admin']);
    });

    it('rejects bad credentials with a LoginError', async () =>
    {
        const login = clientFor(new Map([['op@x', { roles: ['admin'], groups: [] }]]));
        await assert.rejects(login.LoginFederated(tenant, client, { Email: 'ghost@x', Password: 'pw' }), LoginError);
        await assert.rejects(login.LoginLocal(tenant, client, { Email: 'ghost@x', Password: 'pw' }), LoginError);
    });
});
