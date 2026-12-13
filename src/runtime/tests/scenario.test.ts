import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Credentials } from '../client/credentials.js'
import { EnvironmentHandle } from '../client/environment-handle.js'
import type { PlexusSession } from '../client/plexus-session.js'
import { EnvType, Template } from '../wire/wire-types.js'
import { Scenario, ServerRuntimeProvisioner, type IClientLauncher, type IScenarioProvisioner, type ProvisionedEnvironment, type ScenarioSpec } from '../scenario.js'
import type { ILoopEnvironments, LoopEnvironment } from '../server/loop-environments.js'

const Issuer = 'https://idp-acme.hives.pragmatic-tech.ai/realms/acme'
const ConsoleUrl = 'https://acme-ab2c.hives.pragmatic-tech.ai:28444/'
const Edge = 'https://agent.pragmatic-tech.ai'
const EnvName = 'scenario-env'
const BodyBoom = 'body exploded'
const SeedBoom = 'seed exploded'

class Fixture
{
    public static Spec(): ScenarioSpec
    {
        return { Name: EnvName, Template: Template.DevBlank, Type: EnvType.Development }
    }

    public static Handle(): EnvironmentHandle
    {
        return new EnvironmentHandle(EnvName, ConsoleUrl, Issuer, Edge)
    }

    public static Creds(): Credentials
    {
        return new Credentials('owner@acme.pragmatic-tech.ai', '/tmp/pw', '/tmp/ca.pem')
    }
}

class FakeProvisioner implements IScenarioProvisioner
{
    public readonly Log: string[] = []

    public constructor(private readonly failProvision = false)
    {
    }

    public async Provision(spec: ScenarioSpec): Promise<ProvisionedEnvironment>
    {
        this.Log.push('provision:' + spec.Name)
        if (this.failProvision)
        {
            throw new Error(SeedBoom)
        }
        return { Handle: Fixture.Handle(), Credentials: Fixture.Creds() }
    }

    public async Teardown(spec: ScenarioSpec): Promise<void>
    {
        this.Log.push('teardown:' + spec.Name)
    }
}

class FakeClient implements IClientLauncher
{
    public Received: { env: EnvironmentHandle, creds: Credentials } | undefined

    public constructor(private readonly log: string[])
    {
    }

    public async LaunchAgainst(env: EnvironmentHandle, creds: Credentials): Promise<PlexusSession>
    {
        this.log.push('launch')
        this.Received = { env, creds }
        return { Marker: 'session' } as unknown as PlexusSession
    }
}

describe('Scenario', () =>
{
    it('provisions, hands the minted env+creds to the client, runs the body, then tears down once', async () =>
    {
        const server = new FakeProvisioner()
        const client = new FakeClient(server.Log)
        const result = await new Scenario(server, client).Run(Fixture.Spec(), async (session, provisioned) =>
        {
            server.Log.push('body')
            assert.equal((session as unknown as { Marker: string }).Marker, 'session')
            assert.equal(provisioned.Handle, client.Received?.env)
            return 42
        })
        assert.equal(result, 42)
        assert.deepEqual(server.Log, ['provision:' + EnvName, 'launch', 'body', 'teardown:' + EnvName])
        assert.equal(client.Received?.creds.OwnerEmail, Fixture.Creds().OwnerEmail)
        assert.equal(client.Received?.env.Name, EnvName)
    })

    it('still tears down exactly once when the body throws, and rethrows', async () =>
    {
        const server = new FakeProvisioner()
        const client = new FakeClient(server.Log)
        await assert.rejects(new Scenario(server, client).Run(Fixture.Spec(), async () =>
        {
            throw new Error(BodyBoom)
        }), new RegExp(BodyBoom))
        assert.equal(server.Log.filter(l => l.startsWith('teardown')).length, 1)
        assert.deepEqual(server.Log, ['provision:' + EnvName, 'launch', 'teardown:' + EnvName])
    })

    it('tears down when provisioning partially succeeded then threw, and never launches the client', async () =>
    {
        const server = new FakeProvisioner(true)
        const client = new FakeClient(server.Log)
        await assert.rejects(new Scenario(server, client).Run(Fixture.Spec(), async () => 1), new RegExp(SeedBoom))
        assert.deepEqual(server.Log, ['provision:' + EnvName, 'teardown:' + EnvName])
        assert.equal(client.Received, undefined)
    })

    it('tears down when the client launch throws', async () =>
    {
        const server = new FakeProvisioner()
        const client = new FakeClient(server.Log)
        client.LaunchAgainst = async () => { throw new Error(BodyBoom) }
        await assert.rejects(new Scenario(server, client).Run(Fixture.Spec(), async () => 1), new RegExp(BodyBoom))
        assert.deepEqual(server.Log, ['provision:' + EnvName, 'teardown:' + EnvName])
    })

    it('does not mask the body error when teardown also fails', async () =>
    {
        const server = new FakeProvisioner()
        server.Teardown = async () => { throw new Error('teardown failed') }
        const client = new FakeClient(server.Log)
        await assert.rejects(new Scenario(server, client).Run(Fixture.Spec(), async () => { throw new Error(BodyBoom) }), new RegExp(BodyBoom))
    })
})

describe('ServerRuntimeProvisioner', () =>
{
    it('creates the env, seeds, mints, and deletes on teardown', async () =>
    {
        const calls: string[] = []
        const environments = {
            Create: async (name: string): Promise<LoopEnvironment> => { calls.push('create:' + name); return { name, environmentId: 'e1', status: 'ok' } },
            Delete: async (name: string): Promise<boolean> => { calls.push('delete:' + name); return true },
        } as unknown as ILoopEnvironments
        const provisioner = new ServerRuntimeProvisioner(environments,
            { Seed: async (name: string) => { calls.push('seed:' + name) } },
            { Mint: async (name: string) => { calls.push('mint:' + name); return { Handle: Fixture.Handle(), Credentials: Fixture.Creds() } } })
        const provisioned = await provisioner.Provision(Fixture.Spec())
        await provisioner.Teardown(Fixture.Spec())
        assert.equal(provisioned.Handle.Name, EnvName)
        assert.deepEqual(calls, ['create:' + EnvName, 'seed:' + EnvName, 'mint:' + EnvName, 'delete:' + EnvName])
    })
})
