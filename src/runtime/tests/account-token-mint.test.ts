import { describe, it } from 'node:test'
import { createServer, type Server } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import assert from 'node:assert/strict'
import { Credentials } from '../client/credentials.js'
import { AccountKind, AccountMinter, HttpAccountLogin, TempSecretFiles, type IAccountLogin, type ISecretFiles } from '../server/account-minter.js'
import type { ILoopEnvironments } from '../server/loop-environments.js'
import type { CreateAccountParams, GrantMutationDto } from '../wire/wire-types.js'
import { ServerRuntimeProvisioner } from '../scenario.js'
import { EnvironmentHandle } from '../client/environment-handle.js'
import { EnvType, Template } from '../wire/wire-types.js'

class T
{
    public static readonly Env = 'acme-dev'
    public static readonly EnvId = 'env-123'
    public static readonly Origin = 'http://localhost:18100'
    public static readonly KnownToken = 'tok-known-secret'
    public static readonly Issuer = 'https://idp-acme.hives.example.test/realms/acme'
    public static readonly Console = 'https://acme.hives.example.test:28444'
    public static readonly Edge = 'https://agent.example.test'
    public static readonly TokenFileSuffix = '.token'
    public static readonly PasswordFileSuffix = '.password'
}

class Rig
{
    public readonly Created: CreateAccountParams[] = []
    public readonly Grants: GrantMutationDto[] = []
    public readonly Logins: string[] = []
    public readonly Files = new Map<string, string>()
    public readonly Log: string[] = []
    public CleanupCount = 0
    private counter = 0

    public Minter(): AccountMinter
    {
        const envs = {
            AdminCreateAccount: async (_n: string, p: CreateAccountParams) =>
            {
                this.Created.push(p)
            },
            AdminGrantRole: async (_n: string, g: GrantMutationDto) =>
            {
                this.Grants.push(g)
            },
        } as unknown as ILoopEnvironments
        const login: IAccountLogin = {
            Login: async (appUrl, environmentId, email, _password) =>
            {
                this.Logins.push(appUrl + '|' + environmentId + '|' + email)
                return T.KnownToken
            },
        }
        const files: ISecretFiles = {
            Cleanup: () =>
            {
                this.Files.clear()
                this.CleanupCount++
            },
            Write: (label, content) =>
            {
                const path = '/private/' + label + '-' + String(this.counter++)
                this.Files.set(path, content)
                return path
            },
        }
        return new AccountMinter(envs, login, files, { Log: (m: string) => this.Log.push(m) })
    }
}

describe('AccountMinter', () =>
{
    it('creates an account, logs in at the app url, and writes the token to a private file path', async () =>
    {
        const rig = new Rig()
        const account = await rig.Minter().Mint(T.Env, T.EnvId, T.Origin, AccountKind.Owner)
        assert.equal(rig.Created.length, 1)
        assert.equal(rig.Logins[0], T.Origin + '|' + T.EnvId + '|' + rig.Created[0]!.email)
        assert.equal(rig.Files.get(account.TokenFile), T.KnownToken)
        assert.equal(rig.Files.get(account.PasswordFile), rig.Created[0]!.password)
        assert.ok(rig.Grants.length === 1, 'owner kind is granted')
    })

    it('mints a distinct reader (granted) and ungranted (no grant) account on demand', async () =>
    {
        const rig = new Rig()
        const minter = rig.Minter()
        const owner = await minter.Mint(T.Env, T.EnvId, T.Origin, AccountKind.Owner)
        const reader = await minter.Mint(T.Env, T.EnvId, T.Origin, AccountKind.Reader)
        const ungranted = await minter.Mint(T.Env, T.EnvId, T.Origin, AccountKind.Ungranted)
        assert.equal(new Set([owner.TokenFile, reader.TokenFile, ungranted.TokenFile]).size, 3)
        assert.equal(new Set(rig.Created.map(c => c.principalId)).size, 3)
        assert.equal(rig.Grants.length, 2)
        assert.ok(!rig.Grants.some(g => g.subject === rig.Created[2]!.principalId))
    })

    it('never logs a token or password', async () =>
    {
        const rig = new Rig()
        await rig.Minter().Mint(T.Env, T.EnvId, T.Origin, AccountKind.Reader)
        const all = rig.Log.join('\n')
        assert.ok(!all.includes(T.KnownToken))
        assert.ok(!all.includes(rig.Created[0]!.password))
    })

    it('Credentials carries the account token file path and stays redacted', () =>
    {
        const creds = new Credentials('o@x.test', '/pw', '/ca').WithAccountToken('/private/tok')
        assert.equal(creds.AccountTokenFile, '/private/tok')
        assert.equal(creds.OwnerEmail, 'o@x.test')
        assert.ok(!JSON.stringify(creds).includes('/private/tok'))
        assert.throws(() => new Credentials('o@x.test', '/pw', '/ca').AccountTokenFile, /no account token/)
    })

    it('ServerRuntimeProvisioner puts the account token file on the returned Credentials', async () =>
    {
        const rig = new Rig()
        const minter = rig.Minter()
        const handle = new EnvironmentHandle(T.Env, T.Console, T.Issuer, T.Edge)
        const provisioner = new ServerRuntimeProvisioner(
            { Create: async (name: string) => ({ name, environmentId: T.EnvId, status: 'ok' }), Delete: async () => true } as unknown as ILoopEnvironments,
            { Seed: async () => undefined },
            { Mint: async () => ({ Handle: handle, Credentials: new Credentials('o@x.test', '/pw', '/ca') }) },
            { Open: async () => T.Origin, Close: async () => undefined },
            minter)
        const provisioned = await provisioner.Provision({ Name: T.Env, Template: Template.DevBlank, Type: EnvType.Development })
        assert.equal(rig.Files.get(provisioned.Credentials.AccountTokenFile), T.KnownToken)
    })
})

class Fx
{
    public static Build(rig: Rig, failSeed: boolean): ServerRuntimeProvisioner
    {
        const handle = new EnvironmentHandle(T.Env, T.Console, T.Issuer, T.Edge)
        return new ServerRuntimeProvisioner(
            { Create: async (name: string) => ({ name, environmentId: T.EnvId, status: 'ok' }), Delete: async () => true } as unknown as ILoopEnvironments,
            { Seed: async () => { if (failSeed) { throw new Error('seed') } } },
            { Mint: async () => ({ Handle: handle, Credentials: new Credentials('o@x.test', '/pw', '/ca') }) },
            { Open: async () => T.Origin, Close: async () => undefined },
            rig.Minter())
    }

    public static async Serve(status: number, body: string, seen: string[]): Promise<{ server: Server, origin: string }>
    {
        const server = createServer((req, res) =>
        {
            seen.push(req.method + ' ' + req.url)
            res.statusCode = status
            res.end(body)
        })
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
        const addr = server.address() as { port: number }
        return { server, origin: 'http://127.0.0.1:' + String(addr.port) }
    }
}

describe('ServerRuntimeProvisioner secret cleanup', () =>
{
    it('cleans the secret files on teardown', async () =>
    {
        const rig = new Rig()
        const p = Fx.Build(rig, false)
        await p.Provision({ Name: T.Env, Template: Template.DevBlank, Type: EnvType.Development })
        assert.ok(rig.Files.size > 0)
        await p.Teardown({ Name: T.Env, Template: Template.DevBlank, Type: EnvType.Development })
        assert.equal(rig.Files.size, 0)
    })

    it('cleans the secret files when provisioning fails', async () =>
    {
        const rig = new Rig()
        await assert.rejects(Fx.Build(rig, true).Provision({ Name: T.Env, Template: Template.DevBlank, Type: EnvType.Development }))
        assert.ok(rig.CleanupCount >= 1)
    })

    it('refuses an account minter without a reach', () =>
    {
        assert.throws(() => new ServerRuntimeProvisioner({} as ILoopEnvironments, { Seed: async () => undefined }, { Mint: async () => { throw new Error('x') } }, undefined, new Rig().Minter()), /needs an environment reach/)
    })
})

describe('TempSecretFiles', () =>
{
    it('writes a private file and removes the directory on Cleanup', () =>
    {
        const files = new TempSecretFiles()
        const path = files.Write('a-token', 'secret')
        assert.equal(readFileSync(path, 'utf8'), 'secret')
        // Windows ignores the mode argument, so the permission bits are only meaningful on POSIX.
        if (process.platform !== 'win32')
        {
            assert.equal(statSync(path).mode & 0o777, 0o600)
        }
        const dir = dirname(path)
        files.Cleanup()
        assert.ok(!existsSync(dir))
        files.Cleanup()
    })
})

describe('HttpAccountLogin', () =>
{
    it('posts to /auth/login and returns the token', async () =>
    {
        const seen: string[] = []
        const { server, origin } = await Fx.Serve(200, JSON.stringify({ token: T.KnownToken }), seen)
        try
        {
            assert.equal(await new HttpAccountLogin().Login(origin, T.EnvId, 'a@b.test', 'pw'), T.KnownToken)
            assert.equal(seen[0], 'POST /auth/login?environment=' + T.EnvId)
        }
        finally { server.close() }
    })

    it('fails on HTTP errors, missing tokens and non-JSON bodies without quoting the body', async () =>
    {
        for (const [status, body, re] of [[401, 'nope', /HTTP 401/], [200, '{}', /no token/], [200, 'SECRETBODY<html', /not valid JSON/]] as const)
        {
            const { server, origin } = await Fx.Serve(status, body, [])
            try
            {
                await assert.rejects(new HttpAccountLogin().Login(origin, T.EnvId, 'a@b.test', 'pw'), (e: Error) => re.test(e.message) && !e.message.includes('SECRETBODY'))
            }
            finally { server.close() }
        }
    })
})
