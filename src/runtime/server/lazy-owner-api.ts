import type { ApiAnswer } from '../wire/wire-types.js'
import type { ILoopApi } from './loop-api.js'
import { TenantOwnerSession } from './tenant-owner-session.js'

/** A signed-in owner session: same-origin API calls until closed. */
export interface IOwnerSession
{
    Call(method: string, path: string, body?: unknown): Promise<ApiAnswer>
    Close(): Promise<void>
}

/** Signs a tenant owner in at a tenant origin. */
export interface IOwnerSessionOpener
{
    Open(origin: string, email: string, password: string): Promise<IOwnerSession>
}

/** The production opener: a headless Chromium signing in through the tenant's IdP form. */
export class BrowserOwnerSessionOpener implements IOwnerSessionOpener
{
    public Open(origin: string, email: string, password: string): Promise<IOwnerSession>
    {
        return TenantOwnerSession.Open(origin, email, password)
    }
}

/** The owner's tenant API, signed in on first use (one browser per process). */
export class LazyOwnerApi implements ILoopApi
{
    private session: Promise<IOwnerSession> | undefined

    public constructor(
        private readonly origin: string,
        private readonly email: string,
        private readonly password: string,
        private readonly opener: IOwnerSessionOpener = new BrowserOwnerSessionOpener())
    {
    }

    public async Call(method: string, path: string, body?: unknown): Promise<ApiAnswer>
    {
        this.session ??= this.opener.Open(this.origin, this.email, this.password)
        return (await this.session).Call(method, path, body)
    }

    /** Never throws: a sign-in that failed was already reported (redacted) by the caller, and Close must not re-raise it raw. */
    public async Close(): Promise<void>
    {
        if (this.session === undefined)
        {
            return
        }
        try
        {
            await (await this.session).Close()
        }
        catch
        {
            // the sign-in failed, or the browser is already gone
        }
    }
}
