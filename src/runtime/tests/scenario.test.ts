import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Credentials } from '../client/credentials.js'
import { EnvironmentHandle } from '../client/environment-handle.js'
import type { PlexusSession } from '../client/plexus-session.js'
import { EnvType, Template } from '../wire/wire-types.js'
import { Scenario, ServerRuntimeProvisioner, type IClientLauncher, type IScenarioProvisioner, type ProvisionedEnvironment, type ScenarioSpec } from '../scenario.js'
import type { ILoopEnvironments, LoopEnvironment } from '../server/loop-environments.js'

class T
{
    public static readonly Issuer = 'https://idp-acme.hives.pragmatic-tech.ai/realms/acme'
    public static readonly ConsoleUrl = 'https://acme-ab2c.hives.pragmatic-tech.ai:28444/'
    public static readonly Edge = 'https://agent.pragmatic-tech.ai'
    public static readonly EnvName = 'scenario-env'
    public static readonly BodyBoom = 'body exploded'
    public static readonly SeedBoom = 'seed exploded'
    public static readonly TeardownBoom = 'teardown failed'
    public static readonly CloseBoom = 'close failed'
    public static readonly CreateBoom = 'name already exists'
    public static readonly Marker = 'session'
    public static readonly BodyResult = 42
    public static readonly Provision = 'provision:'
    public static readonly Teardown = 'teardown:'
    public static readonly Launch = 'launch'
    public static readonly Body = 'body'
    public static readonly Close = 'close'
    public static readonly Create = 'create:'
    public static readonly Delete = 'delete:'
    public static readonly Seed = 'seed:'
    public static readonly Mint = 'mint:'

    public static Spec(): ScenarioSpec
    {
        return { Name: T.EnvName, Template: Template.DevBlank, Type: EnvType.Development }
    }

    public static Handle(): EnvironmentHandle
    {
        return new EnvironmentHandle(T.EnvName, T.ConsoleUrl, T.Issuer, T.Edge)
    }

    public static Creds(): Credentials
    {
        return new Credentials('owner@acme.pragmatic-tech.ai', '/tmp/pw', '/tmp/ca.pem')
    }

    public static Matching(message: string): RegExp
    {
        return new RegExp(message)
    }
}

class FakeProvisioner implements IScenarioProvisioner
{
    public readonly Log: string[] = []
    public Minted: ProvisionedEnvironment | undefined
    public FailProvision = false
    public FailTeardown = false

    public async Provision(spec: ScenarioSpec): Promise<ProvisionedEnvironment>
    {
        this.Log.push(T.Provision + spec.Name)
        if (this.FailProvision)
        {
            throw new Error(T.SeedBoom)
        }
        this.Minted = { Handle: T.Handle(), Credentials: T.Creds() }
        return this.Minted
    }

    public async Teardown(spec: ScenarioSpec): Promise<void>
    {
        this.Log.push(T.Teardown + spec.Name)
        if (this.FailTeardown)
        {
            throw new Error(T.TeardownBoom)
        }
    }
}

class FakeClient implements IClientLauncher
{
    public Received: { env: EnvironmentHandle, creds: Credentials } | undefined
    public FailLaunch = false
    public FailClose = false

    public constructor(private readonly log: string[])
    {
    }

    public async LaunchAgainst(env: EnvironmentHandle, creds: Credentials): Promise<PlexusSession>
    {
        this.log.push(T.Launch)
        if (this.FailLaunch)
        {
            throw new Error(T.BodyBoom)
        }
        this.Received = { env, creds }
        return {
            Marker: T.Marker,
            Close: async () =>
            {
                this.log.push(T.Close)
                if (this.FailClose)
                {
                    throw new Error(T.CloseBoom)
                }
            },
        } as unknown as PlexusSession
    }
}

class Rig
{
    public readonly Server = new FakeProvisioner()
    public readonly Client = new FakeClient(this.Server.Log)
    public readonly Scenario = new Scenario(this.Server, this.Client)

    public get Log(): string[]
    {
        return this.Server.Log
    }

    public static Throwing(message: string): () => Promise<never>
    {
        return async () =>
        {
            throw new Error(message)
        }
    }
}

describe('Scenario', () =>
{
    it('provisions, hands the minted env+creds to the client, runs the body, closes, then tears down once', async () =>
    {
        const rig = new Rig()
        const result = await rig.Scenario.Run(T.Spec(), async (session, provisioned) =>
        {
            rig.Log.push(T.Body)
            assert.equal((session as unknown as { Marker: string }).Marker, T.Marker)
            assert.equal(provisioned.Handle, rig.Client.Received?.env)
            assert.equal(provisioned.Credentials, rig.Client.Received?.creds)
            return T.BodyResult
        })
        assert.equal(result, T.BodyResult)
        assert.deepEqual(rig.Log, [T.Provision + T.EnvName, T.Launch, T.Body, T.Close, T.Teardown + T.EnvName])
        assert.equal(rig.Client.Received?.env, rig.Server.Minted?.Handle)
        assert.equal(rig.Client.Received?.creds, rig.Server.Minted?.Credentials)
    })

    it('closes the session then tears down exactly once when the body throws, and rethrows', async () =>
    {
        const rig = new Rig()
        await assert.rejects(rig.Scenario.Run(T.Spec(), Rig.Throwing(T.BodyBoom)), T.Matching(T.BodyBoom))
        assert.equal(rig.Log.filter(l => l.startsWith(T.Teardown)).length, 1)
        assert.deepEqual(rig.Log, [T.Provision + T.EnvName, T.Launch, T.Close, T.Teardown + T.EnvName])
    })

    it('tears down when provisioning threw, and never launches or closes a client', async () =>
    {
        const rig = new Rig()
        rig.Server.FailProvision = true
        await assert.rejects(rig.Scenario.Run(T.Spec(), async () => 1), T.Matching(T.SeedBoom))
        assert.deepEqual(rig.Log, [T.Provision + T.EnvName, T.Teardown + T.EnvName])
        assert.equal(rig.Client.Received, undefined)
    })

    it('tears down (with nothing to close) when the client launch throws', async () =>
    {
        const rig = new Rig()
        rig.Client.FailLaunch = true
        await assert.rejects(rig.Scenario.Run(T.Spec(), async () => 1), T.Matching(T.BodyBoom))
        assert.deepEqual(rig.Log, [T.Provision + T.EnvName, T.Launch, T.Teardown + T.EnvName])
    })

    it('does not mask the body error when teardown or close also fail', async () =>
    {
        const rig = new Rig()
        rig.Server.FailTeardown = true
        rig.Client.FailClose = true
        await assert.rejects(rig.Scenario.Run(T.Spec(), Rig.Throwing(T.BodyBoom)), T.Matching(T.BodyBoom))
        assert.deepEqual(rig.Log, [T.Provision + T.EnvName, T.Launch, T.Close, T.Teardown + T.EnvName])
    })

    it('surfaces the teardown error when the body succeeded', async () =>
    {
        const rig = new Rig()
        rig.Server.FailTeardown = true
        await assert.rejects(rig.Scenario.Run(T.Spec(), async () => 1), T.Matching(T.TeardownBoom))
    })

    it('surfaces the close error when the body succeeded, and still tears down', async () =>
    {
        const rig = new Rig()
        rig.Client.FailClose = true
        await assert.rejects(rig.Scenario.Run(T.Spec(), async () => 1), T.Matching(T.CloseBoom))
        assert.deepEqual(rig.Log, [T.Provision + T.EnvName, T.Launch, T.Close, T.Teardown + T.EnvName])
    })
})

class ServerRuntimeProvisionerSuite
{
    public static Build(calls: string[], failCreate: boolean, deleteResult = true): ServerRuntimeProvisioner
    {
        const environments = {
            Create: async (name: string): Promise<LoopEnvironment> =>
            {
                calls.push(T.Create + name)
                if (failCreate)
                {
                    throw new Error(T.CreateBoom)
                }
                return { name, environmentId: 'e1', status: 'ok' }
            },
            Delete: async (name: string): Promise<boolean> =>
            {
                calls.push(T.Delete + name)
                return deleteResult
            },
        } as unknown as ILoopEnvironments
        return new ServerRuntimeProvisioner(environments,
            { Seed: async (name: string) => { calls.push(T.Seed + name) } },
            { Mint: async (name: string) => { calls.push(T.Mint + name); return { Handle: T.Handle(), Credentials: T.Creds() } } })
    }
}

describe('ServerRuntimeProvisioner', () =>
{
    it('creates the env, seeds, mints, and deletes on teardown', async () =>
    {
        const calls: string[] = []
        const provisioner = ServerRuntimeProvisionerSuite.Build(calls, false)
        const provisioned = await provisioner.Provision(T.Spec())
        await provisioner.Teardown(T.Spec())
        assert.equal(provisioned.Handle.Name, T.EnvName)
        assert.deepEqual(calls, [T.Create + T.EnvName, T.Seed + T.EnvName, T.Mint + T.EnvName, T.Delete + T.EnvName])
    })

    it('never deletes a pre-existing environment when Create fails', async () =>
    {
        const calls: string[] = []
        const provisioner = ServerRuntimeProvisionerSuite.Build(calls, true)
        const rig = new Scenario(provisioner, { LaunchAgainst: async () => { throw new Error(T.BodyBoom) } })
        await assert.rejects(rig.Run(T.Spec(), async () => 1), T.Matching(T.CreateBoom))
        assert.deepEqual(calls, [T.Create + T.EnvName])
    })

    it('records a note when the delete found nothing', async () =>
    {
        const calls: string[] = []
        const provisioner = ServerRuntimeProvisionerSuite.Build(calls, false, false)
        await provisioner.Provision(T.Spec())
        await provisioner.Teardown(T.Spec())
        assert.equal(provisioner.Notes.length, 1)
    })
})
