import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Credentials } from '../client/credentials.js'
import { EnvironmentHandle } from '../client/environment-handle.js'
import { EnvType, Template } from '../wire/wire-types.js'
import { ServerRuntimeProvisioner, type IEnvironmentReach, type ScenarioSpec } from '../scenario.js'
import type { ILoopEnvironments, LoopEnvironment } from '../server/loop-environments.js'

class E
{
    public static readonly Name = 'acme-dev'
    public static readonly Origin = 'http://localhost:18100'
    public static readonly EnvironmentId = 'env-123'
    public static readonly WsUrl = 'ws://localhost:18100/?environment=env-123'
    public static readonly ConsoleUrl = 'https://acme.hives.example.test:28444'
    public static readonly Issuer = 'https://idp-acme.hives.example.test/realms/acme'
    public static readonly Edge = 'https://agent.example.test'
    public static readonly OpenCall = 'open:'
    public static readonly CloseCall = 'close:'
    public static readonly CreateCall = 'create:'
    public static readonly SeedCall = 'seed:'
    public static readonly AlreadyClosed = 'forward already closed'
    public static readonly SeedBoom = 'seed failed'

    public static Spec(): ScenarioSpec
    {
        return { Name: E.Name, Template: Template.DevBlank, Type: EnvType.Development }
    }

    public static Handle(): EnvironmentHandle
    {
        return new EnvironmentHandle(E.Name, E.ConsoleUrl, E.Issuer, E.Edge)
    }
}

class FakeReach implements IEnvironmentReach
{
    public constructor(private readonly calls: string[], private readonly failClose = false)
    {
    }

    public async Open(envName: string): Promise<string>
    {
        this.calls.push(E.OpenCall + envName)
        return E.Origin
    }

    public async Close(envName: string): Promise<void>
    {
        this.calls.push(E.CloseCall + envName)
        if (this.failClose)
        {
            throw new Error(E.AlreadyClosed)
        }
    }
}

class Rig
{
    public static Build(calls: string[], options: { failClose?: boolean, failSeed?: boolean, withReach?: boolean } = {}): ServerRuntimeProvisioner
    {
        const environments = {
            Create: async (name: string): Promise<LoopEnvironment> =>
            {
                calls.push(E.CreateCall + name)
                return { name, environmentId: E.EnvironmentId, status: 'ok' }
            },
            Delete: async (): Promise<boolean> => true,
        } as unknown as ILoopEnvironments
        const reach = options.withReach === false ? undefined : new FakeReach(calls, options.failClose)
        return new ServerRuntimeProvisioner(environments,
            { Seed: async (name: string) => { calls.push(E.SeedCall + name); if (options.failSeed) { throw new Error(E.SeedBoom) } } },
            { Mint: async () => ({ Handle: E.Handle(), Credentials: new Credentials('o@x.test', '/tmp/pw', '/tmp/ca.pem') }) },
            reach)
    }
}

describe('EnvironmentHandle endpoint', () =>
{
    it('carries AppUrl and RuntimeWsUrl once given an endpoint, leaving the original untouched', () =>
    {
        const bare = E.Handle()
        const withEndpoint = bare.WithEndpoint(E.Origin, E.WsUrl)
        assert.equal(withEndpoint.AppUrl, E.Origin)
        assert.equal(withEndpoint.RuntimeWsUrl, E.WsUrl)
        assert.equal(withEndpoint.Name, E.Name)
        assert.throws(() => bare.AppUrl, /no app url/)
        assert.throws(() => bare.RuntimeWsUrl, /no runtime/)
    })
})

describe('ServerRuntimeProvisioner runtime endpoint', () =>
{
    it('opens the reach after Create and yields AppUrl + RuntimeWsUrl on the handle', async () =>
    {
        const calls: string[] = []
        const provisioned = await Rig.Build(calls).Provision(E.Spec())
        assert.equal(provisioned.Handle.AppUrl, E.Origin)
        assert.equal(provisioned.Handle.RuntimeWsUrl, E.WsUrl)
        assert.ok(calls.indexOf(E.OpenCall + E.Name) > calls.indexOf(E.CreateCall + E.Name))
    })

    it('closes the reach exactly once on teardown, and a second teardown does not close again', async () =>
    {
        const calls: string[] = []
        const provisioner = Rig.Build(calls)
        await provisioner.Provision(E.Spec())
        await provisioner.Teardown(E.Spec())
        await provisioner.Teardown(E.Spec())
        assert.equal(calls.filter(c => c === E.CloseCall + E.Name).length, 1)
    })

    it('swallows an already-closed reach on teardown and still deletes', async () =>
    {
        const calls: string[] = []
        const provisioner = Rig.Build(calls, { failClose: true })
        await provisioner.Provision(E.Spec())
        await provisioner.Teardown(E.Spec())
        assert.ok(provisioner.Notes.some(n => n.includes(E.AlreadyClosed)))
    })

    it('closes the reach on teardown even when seeding failed after it opened', async () =>
    {
        const calls: string[] = []
        const provisioner = Rig.Build(calls, { failSeed: true })
        await assert.rejects(provisioner.Provision(E.Spec()), new RegExp(E.SeedBoom))
        await provisioner.Teardown(E.Spec())
        assert.equal(calls.filter(c => c === E.CloseCall + E.Name).length, 1)
    })

    it('leaves the handle endpoint unset when no reach is wired', async () =>
    {
        const provisioned = await Rig.Build([], { withReach: false }).Provision(E.Spec())
        assert.throws(() => provisioned.Handle.AppUrl)
    })
})
