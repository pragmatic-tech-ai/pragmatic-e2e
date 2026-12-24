import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { RunLogger } from '../../logging/run-logger.js';
import { ActExecuted, ActInvocationError, ActInvoker } from '../../federation/act-invoker.js';
import { GraphProvisioner } from '../graph-provisioner.js';

const TenantId = 'e2e-journey1';
const EnvName = 'graph-demo';
const GraphName = 'journey-graph';
const Description = 'author-in-TODL / view-in-Plexus journey graph';
const HiveId = 'hv-journey1';
const IntentId = 'intent-graph-1';

interface Call
{
    Area: string;
    Verb: string;
    Params: Record<string, string>;
    Body: unknown;
}

/** Records every invocation and answers with a configurable executed result (or a failure). */
class FakeInvoker implements ActInvoker
{
    public readonly Calls: Call[] = [];
    private result: ActExecuted = { Status: 201, Body: { tenantId: TenantId, hiveId: HiveId, environment: EnvName, graph: GraphName, intentId: IntentId } };
    private failure: ActInvocationError | undefined;

    public Returns(body: unknown): void
    {
        this.result = { Status: 201, Body: body };
    }

    public Fails(error: ActInvocationError): void
    {
        this.failure = error;
    }

    public async Invoke(area: string, verb: string, params: Record<string, string>, body: unknown): Promise<ActExecuted>
    {
        this.Calls.push({ Area: area, Verb: verb, Params: params, Body: body });
        if (this.failure !== undefined)
        {
            throw this.failure;
        }
        return this.result;
    }
}

function logger(): RunLogger
{
    return new RunLogger(join(mkdtempSync(join(tmpdir(), 'graph-prov-')), 'run.log'));
}

describe('GraphProvisioner (platform.graphs.create / delete wrapper)', () =>
{
    it('creates a tenant-keyed graph on the environment and returns the descriptor', async () =>
    {
        const invoker = new FakeInvoker();
        const descriptor = await new GraphProvisioner(invoker).Create(TenantId, EnvName, GraphName, Description, logger());
        assert.equal(invoker.Calls.length, 1);
        const call = invoker.Calls[0]!;
        assert.equal(call.Area, 'graphs');
        assert.equal(call.Verb, 'create');
        assert.deepEqual(call.Params, { id: TenantId });
        assert.deepEqual(call.Body, { environment: EnvName, name: GraphName, description: Description });
        assert.deepEqual(descriptor, { Name: GraphName, Environment: EnvName, IntentId: IntentId });
    });

    it('reads the created graph, environment and intent id from the response', async () =>
    {
        const invoker = new FakeInvoker();
        invoker.Returns({ tenantId: TenantId, hiveId: HiveId, environment: 'other-env', graph: 'other-graph', intentId: 'intent-9' });
        const descriptor = await new GraphProvisioner(invoker).Create(TenantId, EnvName, GraphName, Description, logger());
        assert.deepEqual(descriptor, { Name: 'other-graph', Environment: 'other-env', IntentId: 'intent-9' });
    });

    it('throws when the create response omits the graph name', async () =>
    {
        const invoker = new FakeInvoker();
        invoker.Returns({ tenantId: TenantId, hiveId: HiveId, environment: EnvName, intentId: IntentId });
        await assert.rejects(() => new GraphProvisioner(invoker).Create(TenantId, EnvName, GraphName, Description, logger()), /no graph\/environment\/intentId/);
    });

    it('throws when the create response omits the intent id', async () =>
    {
        const invoker = new FakeInvoker();
        invoker.Returns({ tenantId: TenantId, hiveId: HiveId, environment: EnvName, graph: GraphName });
        await assert.rejects(() => new GraphProvisioner(invoker).Create(TenantId, EnvName, GraphName, Description, logger()), /no graph\/environment\/intentId/);
    });

    it('deletes a graph by environment and name', async () =>
    {
        const invoker = new FakeInvoker();
        await new GraphProvisioner(invoker).Delete(EnvName, GraphName, logger());
        const call = invoker.Calls[0]!;
        assert.equal(call.Area, 'graphs');
        assert.equal(call.Verb, 'delete');
        assert.deepEqual(call.Params, { env: EnvName, graph: GraphName });
        assert.equal(call.Body, undefined);
    });

    it('propagates an ActInvocationError from a refused create (e.g. 409 before the env reconciles)', async () =>
    {
        const invoker = new FakeInvoker();
        invoker.Fails(new ActInvocationError({ Action: 'platform.graphs.create', Status: 409 }));
        await assert.rejects(() => new GraphProvisioner(invoker).Create(TenantId, EnvName, GraphName, Description, logger()), ActInvocationError);
    });
});
