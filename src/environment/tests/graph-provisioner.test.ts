import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { RunLogger } from '../../logging/run-logger.js';
import { ActExecuted, ActInvocationError, ActInvoker } from '../../federation/act-invoker.js';
import { GraphProvisioner } from '../graph-provisioner.js';

const EnvName = 'graph-demo';
const GraphName = 'journey-graph';
const Description = 'author-in-TODL / view-in-Plexus journey graph';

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
    private result: ActExecuted = { Status: 201, Body: { name: GraphName, description: Description, packageCount: 0, createdAt: '2026-12-22T00:00:00Z' } };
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
    it('creates a graph on the environment and returns the descriptor', async () =>
    {
        const invoker = new FakeInvoker();
        const descriptor = await new GraphProvisioner(invoker).Create(EnvName, GraphName, Description, logger());
        assert.equal(invoker.Calls.length, 1);
        const call = invoker.Calls[0]!;
        assert.equal(call.Area, 'graphs');
        assert.equal(call.Verb, 'create');
        assert.deepEqual(call.Params, { env: EnvName });
        assert.deepEqual(call.Body, { name: GraphName, description: Description });
        assert.deepEqual(descriptor, { Name: GraphName, Description: Description });
    });

    it('falls back to the requested description when the response omits it', async () =>
    {
        const invoker = new FakeInvoker();
        invoker.Returns({ name: GraphName, packageCount: 0, createdAt: '2026-12-22T00:00:00Z' });
        const descriptor = await new GraphProvisioner(invoker).Create(EnvName, GraphName, Description, logger());
        assert.deepEqual(descriptor, { Name: GraphName, Description: Description });
    });

    it('throws when the create response omits the graph name', async () =>
    {
        const invoker = new FakeInvoker();
        invoker.Returns({ description: Description, packageCount: 0 });
        await assert.rejects(() => new GraphProvisioner(invoker).Create(EnvName, GraphName, Description, logger()), /no graph name/);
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
        await assert.rejects(() => new GraphProvisioner(invoker).Create(EnvName, GraphName, Description, logger()), ActInvocationError);
    });
});
