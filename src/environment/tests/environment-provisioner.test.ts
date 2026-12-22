import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { RunLogger } from '../../logging/run-logger.js';
import { ActExecuted, ActInvocationError, ActInvoker } from '../../federation/act-invoker.js';
import { EnvironmentProvisioner, EnvironmentPurpose } from '../environment-provisioner.js';

const Tenant = 'e2e-graphview-run-1';
const Hive = 'hv-abc';
const EnvName = 'graph-demo';
const Intent = 'intent-1';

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
    private result: ActExecuted = { Status: 201, Body: { tenantId: Tenant, hiveId: Hive, environment: EnvName, intentId: Intent } };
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
    return new RunLogger(join(mkdtempSync(join(tmpdir(), 'env-prov-')), 'run.log'));
}

describe('EnvironmentProvisioner (platform.environment.create wrapper)', () =>
{
    it('issues a DEVELOPMENT create-environment intent by default and returns the descriptor', async () =>
    {
        const invoker = new FakeInvoker();
        const descriptor = await new EnvironmentProvisioner(invoker).Create(Tenant, EnvName, logger());
        assert.equal(invoker.Calls.length, 1);
        const call = invoker.Calls[0]!;
        assert.equal(call.Area, 'environment');
        assert.equal(call.Verb, 'create');
        assert.deepEqual(call.Params, { id: Tenant });
        assert.deepEqual(call.Body, { environment: EnvName, purpose: 'development' });
        assert.deepEqual(descriptor, { Environment: EnvName, HiveId: Hive, IntentId: Intent });
    });

    it('passes an explicit runtime purpose through to the action', async () =>
    {
        const invoker = new FakeInvoker();
        await new EnvironmentProvisioner(invoker).Create(Tenant, EnvName, logger(), EnvironmentPurpose.Runtime);
        assert.deepEqual(invoker.Calls[0]!.Body, { environment: EnvName, purpose: 'runtime' });
    });

    it('throws when the action response omits a required field', async () =>
    {
        const invoker = new FakeInvoker();
        invoker.Returns({ tenantId: Tenant, environment: EnvName }); // no hiveId / intentId
        await assert.rejects(() => new EnvironmentProvisioner(invoker).Create(Tenant, EnvName, logger()), /no hiveId\/environment\/intentId/);
    });

    it('propagates an ActInvocationError from a refused action (e.g. 403 on a non-disposable tenant)', async () =>
    {
        const invoker = new FakeInvoker();
        invoker.Fails(new ActInvocationError({ Action: 'platform.environment.create', Status: 403 }));
        await assert.rejects(() => new EnvironmentProvisioner(invoker).Create(Tenant, EnvName, logger()), ActInvocationError);
    });
});
