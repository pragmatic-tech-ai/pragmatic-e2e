import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Credentials } from '../client/credentials.js'
import { AccountKind, AccountMinter, type IAccountLogin, type ISecretFiles } from '../server/account-minter.js'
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
