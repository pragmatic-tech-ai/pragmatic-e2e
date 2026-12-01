import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:https'
import { join } from 'node:path'
import { DevCa } from '@pragmatic-tech-ai/pragmatic-identity-source-oidc'
import { FakeOidcIdp } from '@pragmatic-tech-ai/pragmatic-identity-source-oidc/testing'
import { DevHostNames, type CentralLoginEndpoint, type ICentralLogin, type ICentralLoginTokens } from './dev-host.js'

/**
 * A local central-login issuer for a stack that must not reach the platform's own: an OIDC issuer (discovery document and
 * keys, nothing else) served over https on loopback with its own development CA, and the signer of the customer admin's
 * ID token. The console is told its issuer, audience and CA (`PRAGMATIC_ADMIN_CENTRAL_ISSUER`, `_CENTRAL_AUDIENCE`,
 * `_OIDC_CA_BUNDLE`), verifies the token's signature against these keys, and so admits the admin the clients ledger's
 * statement names. It is the platform's customer realm, apart from any tenant's sign-in service. The listener does not hold
 * the process open.
 */
export class LocalCentralLogin implements ICentralLogin, ICentralLoginTokens
{
    private static readonly TlsFolder = 'central-login-tls'
    private static readonly Host = 'localhost'
    private static readonly Loopback = '127.0.0.1'
    private static readonly ErrorEvent = 'error'
    private static readonly JsonType = 'application/json'
    private static readonly ContentTypeHeader = 'content-type'
    private static readonly StatusOk = 200
    private static readonly StatusNotFound = 404
    private static readonly EmailClaim = 'email'
    private static readonly VerifiedClaim = 'email_verified'
    private static readonly SubjectClaim = 'sub'
    private static readonly AudienceClaim = 'aud'
    private static readonly NotStarted = 'the local central login is not started'

    private idp: FakeOidcIdp | undefined
    private server: Server | undefined

    public constructor(private readonly stackDir: string)
    {
    }

    public async Start(): Promise<CentralLoginEndpoint>
    {
        const L = LocalCentralLogin
        const idp = await FakeOidcIdp.Create(DevHostNames.CentralIssuer)
        const tls = DevCa.EnsureAt(join(this.stackDir, L.TlsFolder), L.Host)
        const documents = new Map<string, object>([[new URL(idp.DiscoveryUrl).pathname, idp.DiscoveryDocument()], [new URL(idp.JwksUri).pathname, idp.Jwks()]])
        const server = createServer({ cert: readFileSync(tls.certFile), key: readFileSync(tls.keyFile) }, (request, response) =>
        {
            const document = documents.get(new URL(request.url ?? '', DevHostNames.CentralIssuer).pathname)
            response.statusCode = document === undefined ? L.StatusNotFound : L.StatusOk
            response.setHeader(L.ContentTypeHeader, L.JsonType)
            response.end(document === undefined ? '{}' : JSON.stringify(document))
        })
        await new Promise<void>((done, fail) =>
        {
            server.once(L.ErrorEvent, fail)
            server.listen(DevHostNames.CentralLoginPort, L.Loopback, done)
        })
        server.unref()
        this.idp = idp
        this.server = server
        return { Issuer: DevHostNames.CentralIssuer, Audience: DevHostNames.CentralAudience, CaFile: tls.caFile }
    }

    /** An ID token of the local issuer for the customer admin `subject` (`email`, verified), for the central audience. */
    public async MintAdminToken(subject: string, email: string): Promise<string>
    {
        const L = LocalCentralLogin
        if (this.idp === undefined)
        {
            throw new Error(L.NotStarted)
        }
        return this.idp.MintIdToken({ [L.SubjectClaim]: subject, [L.AudienceClaim]: DevHostNames.CentralAudience, [L.EmailClaim]: email, [L.VerifiedClaim]: true })
    }

    public async Close(): Promise<void>
    {
        const server = this.server
        this.server = undefined
        if (server !== undefined)
        {
            await new Promise<void>(done => server.close(() => done()))
        }
    }
}
