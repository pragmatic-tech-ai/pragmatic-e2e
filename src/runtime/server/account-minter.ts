import { randomBytes } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ILoopEnvironments } from './loop-environments.js'

/** Which principal to mint: the env's account (granted), a reader (granted viewer), or an ungranted one (no grant, for RBAC denial). */
export enum AccountKind
{
    Owner = 'owner',
    Reader = 'reader',
    Ungranted = 'ungranted',
}

/** A minted account: its identity and the private files holding its secrets (paths only, never values). */
export interface MintedAccount
{
    Email: string
    PrincipalId: string
    PasswordFile: string
    TokenFile: string
}

/** Signs an account in at the environment server's `/auth/login` and answers the bearer token. */
export interface IAccountLogin
{
    Login(appUrl: string, environmentId: string, email: string, password: string): Promise<string>
}

/** Writes a secret to a private file and answers its path. */
export interface ISecretFiles
{
    Write(label: string, content: string): string
}

/** Non-secret progress notes. */
export interface IMintLog
{
    Log(message: string): void
}

/** The environment server's bearer login over HTTP. */
export class HttpAccountLogin implements IAccountLogin
{
    private static readonly LoginPath = '/auth/login?environment='
    private static readonly MethodPost = 'POST'
    private static readonly ContentTypeHeader = 'Content-Type'
    private static readonly JsonContentType = 'application/json'
    private static readonly LoginFailedPrefix = 'environment login failed with HTTP '
    private static readonly MissingToken = 'environment login response contained no token'

    public async Login(appUrl: string, environmentId: string, email: string, password: string): Promise<string>
    {
        const C = HttpAccountLogin
        const response = await fetch(appUrl + C.LoginPath + encodeURIComponent(environmentId), {
            method: C.MethodPost,
            headers: { [C.ContentTypeHeader]: C.JsonContentType },
            body: JSON.stringify({ email, password }),
        })
        const text = await response.text()
        if (!response.ok)
        {
            throw new Error(C.LoginFailedPrefix + String(response.status))
        }
        const token = (JSON.parse(text) as { token?: unknown }).token
        if (typeof token !== 'string' || token === '')
        {
            throw new Error(C.MissingToken)
        }
        return token
    }
}

/** Secret files in a private (0700) temp directory, each mode 0600. */
export class TempSecretFiles implements ISecretFiles
{
    private static readonly DirPrefix = 'e2e-accounts-'
    private static readonly Utf8 = 'utf8'
    private static readonly OwnerOnlyFile = 0o600
    private static readonly OwnerOnlyDir = 0o700
    private static readonly NameSep = '-'
    private static readonly RandomBytes = 6
    private static readonly RandomEncoding = 'hex'

    private dir: string | undefined

    public Write(label: string, content: string): string
    {
        const C = TempSecretFiles
        this.dir ??= mkdtempSync(join(tmpdir(), C.DirPrefix), { encoding: C.Utf8 })
        const path = join(this.dir, label + C.NameSep + randomBytes(C.RandomBytes).toString(C.RandomEncoding))
        writeFileSync(path, content, { encoding: C.Utf8, mode: C.OwnerOnlyFile })
        return path
    }
}

/** Creates tenant-API accounts in an environment and signs them in, keeping only file paths. */
export class AccountMinter
{
    private static readonly ViewerRole = 'Viewer'
    private static readonly RealmKind = 'Realm'
    private static readonly PasswordBytes = 12
    private static readonly PasswordEncoding = 'base64url'
    private static readonly IdBytes = 4
    private static readonly IdEncoding = 'hex'
    private static readonly PrincipalPrefix = 'e2e-'
    private static readonly PrincipalSep = '-'
    private static readonly EmailDomain = '@e2e.test'
    private static readonly PasswordLabelSuffix = '-password'
    private static readonly TokenLabelSuffix = '-token'
    private static readonly MintedNote = 'minted account kind: '

    public constructor(
        private readonly environments: ILoopEnvironments,
        private readonly login: IAccountLogin,
        private readonly files: ISecretFiles,
        private readonly log: IMintLog)
    {
    }

    /** Creates an account of the kind (reader and owner get a realm Viewer grant; ungranted gets none), logs in, and writes password + token to private files. */
    public async Mint(envName: string, environmentId: string, appUrl: string, kind: AccountKind): Promise<MintedAccount>
    {
        const C = AccountMinter
        const principalId = C.PrincipalPrefix + kind + C.PrincipalSep + randomBytes(C.IdBytes).toString(C.IdEncoding)
        const email = principalId + C.EmailDomain
        const password = randomBytes(C.PasswordBytes).toString(C.PasswordEncoding)
        await this.environments.AdminCreateAccount(envName, { email, principalId, password })
        if (kind !== AccountKind.Ungranted)
        {
            await this.environments.AdminGrantRole(envName, { subject: principalId, role: C.ViewerRole, resourceKind: C.RealmKind, resourcePath: [] })
        }
        const token = await this.login.Login(appUrl, environmentId, email, password)
        const passwordFile = this.files.Write(kind + C.PasswordLabelSuffix, password)
        const tokenFile = this.files.Write(kind + C.TokenLabelSuffix, token)
        this.log.Log(C.MintedNote + kind)
        return { Email: email, PrincipalId: principalId, PasswordFile: passwordFile, TokenFile: tokenFile }
    }
}
