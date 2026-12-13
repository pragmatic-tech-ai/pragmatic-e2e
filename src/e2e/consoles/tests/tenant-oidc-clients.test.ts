import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { describe, it } from 'node:test'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { ConsoleTarget, ConsoleTargetEnv } from '../console-target.js'

/** A raw HTTP exchange result; redirects are read, never followed. */
class RawResponse
{
    public constructor(public readonly Status: number, public readonly Location: string | undefined, public readonly Body: string)
    {
    }
}

/** Plays the browser/desktop app against the tenant console's sign-in surface: raw requests, an optional Host override. */
class RawClient
{
    private static readonly HostHeader = 'Host'
    private static readonly ContentTypeHeader = 'Content-Type'
    private static readonly ContentLengthHeader = 'Content-Length'
    private static readonly JsonType = 'application/json'
    private static readonly HttpsScheme = 'https:'
    private static readonly Utf8 = 'utf8'

    public constructor(private readonly baseUrl: string)
    {
    }

    public Get(path: string, host?: string): Promise<RawResponse>
    {
        return this.Send('GET', path, undefined, host)
    }

    public Post(path: string, body: unknown): Promise<RawResponse>
    {
        return this.Send('POST', path, JSON.stringify(body), undefined)
    }

    private Send(method: string, path: string, body: string | undefined, host: string | undefined): Promise<RawResponse>
    {
        const url = new URL(path, this.baseUrl)
        const headers: Record<string, string> = {}
        if (host !== undefined)
        {
            headers[RawClient.HostHeader] = host
        }
        if (body !== undefined)
        {
            headers[RawClient.ContentTypeHeader] = RawClient.JsonType
            headers[RawClient.ContentLengthHeader] = String(Buffer.byteLength(body))
        }
        const send = url.protocol === RawClient.HttpsScheme ? httpsRequest : httpRequest
        return new Promise<RawResponse>((resolve, reject) =>
        {
            const req = send(url, { method, headers }, (res: IncomingMessage) =>
            {
                const chunks: Buffer[] = []
                res.on('data', (c: Buffer) => chunks.push(c))
                res.on('end', () => resolve(new RawResponse(res.statusCode ?? 0, res.headers.location, Buffer.concat(chunks).toString(RawClient.Utf8))))
                res.on('error', reject)
            })
            req.on('error', reject)
            if (body !== undefined)
            {
                req.write(body)
            }
            req.end()
        })
    }
}

/** Black-box assertions on the tenant console's OIDC sign-in surface (begin redirect, desktop begin); the tenant-OIDC-client service is observed only through them. */
class Oidc
{
    public static readonly Target = new ConsoleTarget()
    public static readonly Env = ConsoleTargetEnv
    public static readonly BeginPath = '/tenant-auth/oidc/begin'
    public static readonly CallbackPath = '/tenant-auth/oidc/callback'
    public static readonly DesktopBeginPath = '/desktop/sign-in/begin'
    public static readonly RealmsSegment = '/realms/'
    public static readonly AuthorizeSegment = '/authorize'
    public static readonly ClientIdParam = 'client_id'
    public static readonly RedirectUriParam = 'redirect_uri'
    public static readonly CodeChallengeParam = 'code_challenge'
    public static readonly ClientSecretParam = 'client_secret'
    public static readonly AuthorizeUrlKey = 'authorizeUrl'
    public static readonly TenantIdKey = 'tenantId'
    public static readonly RedirectUriKey = 'redirectUri'
    public static readonly BindingChallengeKey = 'bindingChallenge'
    public static readonly DesktopCallback = 'http://127.0.0.1:51234/pragmatic-desktop/callback'
    public static readonly UnknownHost = 'unknown-tenant.invalid'
    public static readonly StatusFound = 302
    public static readonly StatusOk = 200
    public static readonly ChallengeBytes = 32
    public static readonly ConcurrentBegins = 2
    public static readonly BeginVars: readonly string[] = [ConsoleTargetEnv.TenantUrl, ConsoleTargetEnv.TenantId]
    public static readonly SkipFullSignIn = 'HANDED TO TASK 10 client-runtime suite (b): a full sign-in (Begin, the real login page, Complete) yields the seeded owner with the tenant claim; the user-visible outcome is owner signed in and tenant shown (ledger tenant-oidc-clients.test.ts:302-318).'
    public static readonly SkipStoreContents = 'needs a durable secret-store inspection endpoint (the console exposes no route reading SqlSecretStore / TenantAdminClients contents): the minted console and desktop client secrets, their registry rows, and the stored-vs-returned secret equality (ledger tenant-oidc-clients.test.ts:290, 428-429).'
    public static readonly SkipRotation = 'needs a rotation-state inspection endpoint plus a controllable clock (no route exposes rotatedAt, and the 168h TTL cannot be advanced from outside): rotation-after-TTL, reuse-within-TTL, one registration per process (ledger tenant-oidc-clients.test.ts:345, 351).'
    public static readonly SkipStateInjection = 'needs a durable-registry seed/inspection endpoint (state injection: a record with a missing stored secret, a corrupt rotatedAt, via Registry.Put) (ledger tenant-oidc-clients.test.ts:375, 391-393).'
    public static readonly SkipFailedRegistration = 'needs an IdP-registration fault-injection hook and a secret-store inspection endpoint to compare the error text with the stored secret (ledger tenant-oidc-clients.test.ts:443).'
    public static readonly SkipOneRegistration = 'needs an IdP admin client-list route (the tenant IdP admin API under /_admin/realms/<realm> has POST/DELETE for clients but no GET list) to count registrations for "exactly one registration" under concurrency (ledger tenant-oidc-clients.test.ts:402-415).'
    public static readonly SkipInProcess = 'TenantOidcClients / TenantAdminClientRegistry / SqlSecretStore in-process units (fake IdP, pg-mem stores, recording admin clients, injected clock) are not black-box e2e: retired to the console repo unit suites (see retired-to-console-repo.md, tenant-oidc-clients.test.ts rows).'

    public static Console(): RawClient
    {
        return new RawClient(Oidc.Target.Value(Oidc.Env.TenantUrl))
    }

    public static AuthorizeUrlOf(response: RawResponse): URL
    {
        assert.equal(response.Status, Oidc.StatusFound, 'begin redirects to the IdP')
        return new URL(response.Location as string)
    }

    public static Challenge(): string
    {
        return randomBytes(Oidc.ChallengeBytes).toString('base64url')
    }
}

describe('tenant OIDC clients via the console sign-in surface (black-box)', () =>
{
    it('begin redirects to the tenant realm authorize endpoint with the console client, the console callback and a PKCE challenge', { skip: Oidc.Target.SkipUnless(Oidc.BeginVars) }, async () =>
    {
        const url = Oidc.AuthorizeUrlOf(await Oidc.Console().Get(Oidc.BeginPath))
        assert.ok(url.pathname.includes(Oidc.RealmsSegment + Oidc.Target.Value(Oidc.Env.TenantId)), 'the issuer is the tenant realm')
        assert.ok(url.pathname.endsWith(Oidc.AuthorizeSegment))
        assert.ok((url.searchParams.get(Oidc.ClientIdParam) ?? '').length > 0)
        assert.equal(url.searchParams.get(Oidc.RedirectUriParam), new URL(Oidc.CallbackPath, Oidc.Target.Value(Oidc.Env.TenantUrl)).toString())
        assert.ok((url.searchParams.get(Oidc.CodeChallengeParam) ?? '').length > 0)
        assert.equal(url.searchParams.get(Oidc.ClientSecretParam), null, 'the client secret never rides the browser URL')
    })

    it('the request host selects the tenant: an unknown host gets no authorize redirect', { skip: Oidc.Target.SkipUnless(Oidc.BeginVars) }, async () =>
    {
        const refused = await Oidc.Console().Get(Oidc.BeginPath, Oidc.UnknownHost)
        const toIdp = refused.Status === Oidc.StatusFound && (refused.Location ?? '').includes(Oidc.AuthorizeSegment)
        assert.ok(!toIdp, 'an unknown tenant host is never sent to an IdP authorize endpoint')
    })

    it('concurrent first begins both succeed with one console client id', { skip: Oidc.Target.SkipUnless(Oidc.BeginVars) }, async () =>
    {
        const begins = await Promise.all(Array.from({ length: Oidc.ConcurrentBegins }, () => Oidc.Console().Get(Oidc.BeginPath)))
        const ids = new Set(begins.map(b => Oidc.AuthorizeUrlOf(b).searchParams.get(Oidc.ClientIdParam)))
        assert.equal(ids.size, 1)
    })

    it('the desktop begin answers an authorize URL with its own client id and the port-ful loopback callback', { skip: Oidc.Target.SkipUnless(Oidc.BeginVars) }, async () =>
    {
        const console = Oidc.AuthorizeUrlOf(await Oidc.Console().Get(Oidc.BeginPath))
        const desktop = await Oidc.Console().Post(Oidc.DesktopBeginPath, {
            [Oidc.TenantIdKey]: Oidc.Target.Value(Oidc.Env.TenantId),
            [Oidc.RedirectUriKey]: Oidc.DesktopCallback,
            [Oidc.BindingChallengeKey]: Oidc.Challenge(),
        })
        assert.equal(desktop.Status, Oidc.StatusOk)
        const url = new URL((JSON.parse(desktop.Body) as Record<string, string>)[Oidc.AuthorizeUrlKey] as string)
        assert.equal(url.searchParams.get(Oidc.RedirectUriParam), Oidc.DesktopCallback)
        assert.notEqual(url.searchParams.get(Oidc.ClientIdParam), console.searchParams.get(Oidc.ClientIdParam))
        assert.equal(url.searchParams.get(Oidc.ClientSecretParam), null)
        assert.ok(!desktop.Body.includes(Oidc.ClientSecretParam), 'no secret in the desktop begin answer')
    })

    it.skip('a full sign-in lands the seeded owner with the tenant claim [handed to Task 10 client-runtime suite]', () =>
    {
        assert.fail(Oidc.SkipFullSignIn)
    })

    it.skip('exactly one registration is made under concurrent first calls [needs IdP client-list route]', () =>
    {
        assert.fail(Oidc.SkipOneRegistration)
    })

    it.skip('the returned and desktop client secrets equal the durable store values [needs secret-store inspection endpoint]', () =>
    {
        assert.fail(Oidc.SkipStoreContents)
    })

    it.skip('the secret is reused within the TTL and rotates after it [needs rotation-state endpoint and clock control]', () =>
    {
        assert.fail(Oidc.SkipRotation)
    })

    it.skip('a record with a missing secret or a corrupt rotatedAt mints/rotates [needs durable-registry seed endpoint]', () =>
    {
        assert.fail(Oidc.SkipStateInjection)
    })

    it.skip('a failed IdP registration rejects without the stored secret in the error [needs fault-injection and secret-store inspection]', () =>
    {
        assert.fail(Oidc.SkipFailedRegistration)
    })

    it.skip('TenantOidcClients in-process semantics (stores, registry, fresh-process reuse, recording admin client) [belong in the console repo unit suites]', () =>
    {
        assert.fail(Oidc.SkipInProcess)
    })
})
