// Signs the Owner in to an engine console (OIDC begin -> realm password login -> callback) and lists or rejects the
// platform intents the hive agent forwards to the console (C3.4 Task 8 Step 2). Never prints the password or cookie.
// Usage: OWNER_PASSWORD_FILE=<file> node engine-intents.mjs <console-origin> <owner-email> list
//        OWNER_PASSWORD_FILE=<file> node engine-intents.mjs <console-origin> <owner-email> reject <environment>
import { readFileSync } from 'node:fs'

class EngineIntents
{
    static BeginPath = '/tenant-auth/oidc/begin'
    static SessionPath = '/tenant-auth/session'
    static IntentsPath = '/tenant-api/intents'
    static SessionCookie = 'pts_session'
    static PasswordMethod = 'password'
    static LoginSuffix = '/login'
    static AuthorizeMarker = '/protocol/openid-connect/auth'
    static Manual = 'manual'

    constructor(origin, email, password)
    {
        this.origin = origin
        this.email = email
        this.password = password
        this.cookies = new Map()
    }

    static async Main(argv, env)
    {
        const [origin, email, command, environment] = argv
        const password = readFileSync(env.OWNER_PASSWORD_FILE, 'utf8').trim()
        const session = new EngineIntents(origin, email, password)
        const principal = await session.SignIn()
        console.log('signed in: ' + principal)
        const listing = await session.List()
        console.log('intents listing: ' + JSON.stringify(listing))
        if (command === 'reject')
        {
            const items = Array.isArray(listing) ? listing : (listing.Intents ?? listing.intents ?? listing.Kept ?? [])
            const match = items.find(it => (it.Action?.Environment ?? it.action?.Environment ?? it.Environment) === environment)
            if (match === undefined)
            {
                throw new Error('no kept intent for environment ' + environment)
            }
            const id = match.Id ?? match.id ?? match.IntentId ?? match.intentId
            const digest = match.Digest ?? match.digest ?? match.IntentDigest ?? match.intentDigest
            console.log('rejecting intent id=' + id + ' digest=' + digest)
            const res = await session.Reject(id, digest)
            console.log('reject result: ' + res)
        }
    }

    async List()
    {
        const res = await this.Fetch(this.origin + EngineIntents.IntentsPath)
        const text = await res.text()
        if (res.status !== 200)
        {
            throw new Error('list answered ' + res.status + ' ' + text.slice(0, 300))
        }
        try { return JSON.parse(text) } catch { return text }
    }

    async Reject(id, digest)
    {
        const res = await this.Fetch(this.origin + EngineIntents.IntentsPath + '/' + id + '/reject', {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: this.origin },
            body: JSON.stringify({ IntentDigest: digest }),
        })
        return res.status + ' ' + (await res.text()).slice(0, 600)
    }

    async SignIn()
    {
        const C = EngineIntents
        const begin = await this.Fetch(this.origin + C.BeginPath)
        const authorize = begin.headers.get('location')
        if (begin.status !== 302 || authorize === null || !authorize.includes(C.AuthorizeMarker))
        {
            throw new Error('the console did not redirect to the sign-in service (status ' + begin.status + ')')
        }
        const url = new URL(authorize)
        await fetch(authorize, { redirect: C.Manual })
        const login = url.origin + url.pathname.slice(0, url.pathname.indexOf(C.AuthorizeMarker)) + C.LoginSuffix
        const answer = await fetch(login, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: url.origin },
            body: JSON.stringify({ request: url.search.slice(1), method: C.PasswordMethod, email: this.email, password: this.password }),
        })
        const body = await answer.json().catch(() => ({}))
        if (answer.status !== 200 || typeof body.redirect !== 'string')
        {
            throw new Error('the sign-in service refused the login: ' + answer.status + ' ' + (body.error ?? ''))
        }
        const callback = await this.Fetch(body.redirect)
        if (callback.status !== 302 || !this.cookies.has(C.SessionCookie))
        {
            throw new Error('the console callback set no session (status ' + callback.status + ')')
        }
        const session = await this.Fetch(this.origin + C.SessionPath)
        const who = await session.json().catch(() => ({}))
        return who.principalId ?? who.email ?? 'the Owner'
    }

    async Fetch(url, init = {})
    {
        const cookie = [...this.cookies].map(([k, v]) => k + '=' + v).join('; ')
        const response = await fetch(url, { ...init, redirect: EngineIntents.Manual, headers: { ...(init.headers ?? {}), ...(cookie === '' ? {} : { cookie }) } })
        for (const line of response.headers.getSetCookie())
        {
            const [pair] = line.split(';')
            const at = pair.indexOf('=')
            this.cookies.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim())
        }
        return response
    }
}

EngineIntents.Main(process.argv.slice(2), process.env).catch(error =>
{
    console.error('engine-intents failed: ' + (error instanceof Error ? error.message : String(error)))
    process.exitCode = 1
})
