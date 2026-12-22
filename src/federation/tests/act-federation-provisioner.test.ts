import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { RunLogger } from '../../logging/run-logger.js';
import { FederatedLoginSuite } from '../../suites/federated-login-suite.js';
import { ResolvedTarget } from '../../targets/resolved-target.js';
import { TargetProfile } from '../../targets/target-profile.js';
import { ActFederationProvisioner } from '../act-federation-provisioner.js';
import { ActExecuted, ActInvocationError, ActInvoker, ProcessActInvoker } from '../act-invoker.js';
import { FederationConfigError, FederationEnvVar, FederationRunConfig } from '../federation-run-config.js';

const Tenant = 'e2e-fedlogin';
const Secrets = ['admin-token-S', 'ca-pem-S', 'client-secret-S', 'owner-pw-S', 'owner-reset-S', 'operator-pw-S', 'plain-pw-S'];

interface Call
{
    Key: string;
    Params: Record<string, string>;
    Body: unknown;
}

class FakeInvoker implements ActInvoker
{
    public readonly Calls: Call[] = [];
    public readonly Failures = new Map<string, ActInvocationError[]>();
    public readonly Bodies = new Map<string, unknown>([
        ['tenant create', { id: Tenant, ownerEmail: 'owner@x', owner: { email: 'owner@x', password: 'owner-pw-S' } }],
        ['provision run', { secrets: { ownerPassword: 'owner-pw-provision' } }],
        ['tenant-realm register-login-client', { clientId: 'e2e-fedlogin-run-1', redirectUris: ['https://cb.test/callback'], secret: 'client-secret-S' }],
        ['tenant-realm reset-owner-password', { ownerEmail: 'owner@x', ownerPassword: 'owner-reset-S' }],
    ]);
    // Both the operator and the plain principal go through seed-principal; the control plane mints the id and, for
    // operator:true, also returns the per-tenant group it added them to.
    private static readonly OperatorSeed = { principalId: 'e2e-fedlogin-e2e-op', password: 'operator-pw-S', group: `/tenant-admins/${Tenant}` };
    private static readonly PlainSeed = { principalId: 'e2e-fedlogin-e2e-abc', password: 'plain-pw-S' };

    public async Invoke(area: string, verb: string, params: Record<string, string>, body: unknown): Promise<ActExecuted>
    {
        const key = `${area} ${verb}`;
        this.Calls.push({ Key: key, Params: params, Body: body });
        const failure = this.Failures.get(key)?.shift();
        if (failure !== undefined)
        {
            throw failure;
        }
        if (key === 'org-operators seed-principal')
        {
            const asOperator = (body as { operator?: boolean }).operator === true;
            return { Status: 201, Body: asOperator ? FakeInvoker.OperatorSeed : FakeInvoker.PlainSeed };
        }
        return { Status: 200, Body: this.Bodies.get(key) };
    }

    public Keys(): string[]
    {
        return this.Calls.map((c) => c.Key);
    }

    public Call(key: string): Call
    {
        const call = this.Calls.find((c) => c.Key === key);
        assert.ok(call, `no call ${key}`);
        return call;
    }

    /** The nth (0-based) call of a key, for the two seed-principal / teardown-principal calls. */
    public CallN(key: string, n: number): Call
    {
        const calls = this.Calls.filter((c) => c.Key === key);
        assert.ok(calls[n], `no call ${key}#${n}`);
        return calls[n];
    }
}

function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv
{
    const caFile = join(mkdtempSync(join(tmpdir(), 'e2e-ca-')), 'ca.pem');
    writeFileSync(caFile, 'ca-pem-S', 'utf8');
    return {
        [FederationEnvVar.ClientId]: 'pragmatic',
        [FederationEnvVar.TenantIdpAdminUrl]: 'https://hive-idp.test/_admin',
        [FederationEnvVar.TenantIdpPublicIssuerBase]: 'https://hive-idp.test',
        [FederationEnvVar.TenantIdpAdminToken]: 'admin-token-S',
        [FederationEnvVar.TenantIdpCaFile]: caFile,
        ...overrides,
    };
}

function target(): ResolvedTarget
{
    const profile: TargetProfile = { name: 'e2e', tenant: Tenant, environment: 'dev', graphWs: 'wss://x/ws', consoleApi: 'https://x/api', secrets: {} };
    return new ResolvedTarget(profile, {});
}

function logger(): { Log: RunLogger; Text: () => string }
{
    const file = join(mkdtempSync(join(tmpdir(), 'e2e-act-')), 'run.log');
    writeFileSync(file, '', 'utf8');
    return { Log: new RunLogger(file), Text: () => readFileSync(file, 'utf8') };
}

function provisioner(invoker: ActInvoker, overrides: NodeJS.ProcessEnv = {}): ActFederationProvisioner
{
    return new ActFederationProvisioner(invoker, FederationRunConfig.FromEnv(env(overrides)));
}

const HiveEnv: NodeJS.ProcessEnv = {
    [FederationEnvVar.SkipProvision]: 'false',
    [FederationEnvVar.HiveId]: 'e2e-hive',
    [FederationEnvVar.HiveDisplayName]: 'E2E hive',
    [FederationEnvVar.HiveCluster]: 'cluster-value',
    [FederationEnvVar.HiveRegistry]: 'registry-value',
};

describe('ActFederationProvisioner', () =>
{
    it('invokes the governed actions in order with the expected params and bodies', async () =>
    {
        const invoker = new FakeInvoker();
        const log = logger();
        await provisioner(invoker).Provision(target(), 'run-1', log.Log);

        assert.deepEqual(invoker.Keys(), [
            'tenant create',
            'tenant-realm register-login-client',
            'tenant-realm reset-owner-password',
            'org-operators seed-principal',
            'org-operators seed-principal',
        ]);
        const reset = invoker.Call('tenant-realm reset-owner-password');
        assert.deepEqual(reset.Params, { id: Tenant });
        assert.deepEqual(reset.Body, {
            idpTarget: { adminUrl: 'https://hive-idp.test/_admin', publicIssuerBase: 'https://hive-idp.test' },
            idpTargetCredential: { adminToken: 'admin-token-S', ca: 'ca-pem-S' },
        });
        assert.deepEqual(invoker.Call('tenant create').Body, {
            id: Tenant,
            displayName: `E2E federated login ${Tenant}`,
            clientId: 'pragmatic',
            ownerEmail: 'owner-run-1@e2e.pragmatic-tech.ai',
            tags: ['temporary', 'teardown'],
        });
        const register = invoker.Call('tenant-realm register-login-client');
        assert.deepEqual(register.Params, { id: Tenant });
        assert.deepEqual(register.Body, {
            clientId: 'e2e-fedlogin-run-1',
            redirectUris: [`https://${Tenant}.hives.pragmatic-tech.ai/oidc/callback`],
            idpTarget: { adminUrl: 'https://hive-idp.test/_admin', publicIssuerBase: 'https://hive-idp.test' },
            idpTargetCredential: { adminToken: 'admin-token-S', ca: 'ca-pem-S' },
        });
        // The operator is the first seed-principal (operator:true); the plain principal the second (no group).
        const operatorSeed = invoker.CallN('org-operators seed-principal', 0);
        assert.deepEqual(operatorSeed.Params, { id: Tenant });
        assert.deepEqual(operatorSeed.Body, { email: 'op-run-1@e2e.pragmatic-tech.ai', displayName: 'E2E Operator run-1', operator: true });
        const plain = invoker.CallN('org-operators seed-principal', 1);
        assert.deepEqual(plain.Params, { id: Tenant });
        assert.deepEqual(plain.Body, { email: 'plain-run-1@e2e.pragmatic-tech.ai', displayName: 'E2E Plain run-1' });
        for (const secret of Secrets)
        {
            assert.ok(!log.Text().includes(secret), 'a secret reached the log');
        }
    });

    it('assembles the plan from the config and the action responses', async () =>
    {
        const plan = await provisioner(new FakeInvoker()).Provision(target(), 'run-1', logger().Log);
        assert.deepEqual(plan, {
            RunId: 'run-1',
            TestTenant: Tenant,
            TenantRealm: { IssuerBase: 'https://hive-idp.test', Realm: Tenant },
            ParentRealm: { IssuerBase: 'https://login.pragmatic-tech.ai', Realm: 'org-pragmatic' },
            ClientId: 'e2e-fedlogin-run-1',
            ClientSecret: 'client-secret-S',
            RedirectUri: 'https://cb.test/callback',
            OperatorGroup: `/tenant-admins/${Tenant}`,
            GroupMappedRealms: [Tenant],
            Operator: { Email: 'op-run-1@e2e.pragmatic-tech.ai', Password: 'operator-pw-S' },
            PlainPrincipal: { Email: 'plain-run-1@e2e.pragmatic-tech.ai', Password: 'plain-pw-S' },
            BreakGlassOwner: { Email: 'owner@x', Password: 'owner-reset-S' },
        });
    });

    it('throws when the owner-password reset returns no password, and teardown still removes what was created', async () =>
    {
        const invoker = new FakeInvoker();
        invoker.Bodies.delete('tenant-realm reset-owner-password');
        const subject = provisioner(invoker);
        await assert.rejects(subject.Provision(target(), 'run-1', logger().Log), /ownerPassword/);
        await subject.Teardown(logger().Log);
        assert.deepEqual(invoker.Keys(), [
            'tenant create',
            'tenant-realm register-login-client',
            'tenant-realm reset-owner-password',
            'tenant-realm deregister-login-client',
            'tenant deregister-broker',
            'tenant delete',
        ]);
    });

    it('runs provision only with explicit hive coordinates, and deletes that hive before the tenant', async () =>
    {
        const invoker = new FakeInvoker();
        invoker.Bodies.set('tenant create', { id: Tenant, owner: { email: 'owner@x' } });
        const subject = provisioner(invoker, HiveEnv);
        const plan = await subject.Provision(target(), 'run-1', logger().Log);
        assert.equal(plan.BreakGlassOwner.Password, 'owner-reset-S');
        assert.deepEqual(invoker.Call('provision run').Body, {
            client: { id: 'pragmatic', existing: true },
            tenant: { id: Tenant, existing: true },
            hive: { id: 'e2e-hive', displayName: 'E2E hive', cluster: 'cluster-value', registry: 'registry-value' },
            tags: ['temporary', 'teardown'],
        });
        await subject.Teardown(logger().Log);
        assert.deepEqual(invoker.Keys().slice(-2), ['hive delete', 'tenant delete']);
    });

    it('tears down in reverse order and continues past a failed step', async () =>
    {
        const invoker = new FakeInvoker();
        const subject = provisioner(invoker);
        await subject.Provision(target(), 'run-1', logger().Log);
        invoker.Calls.length = 0;
        // The plain principal's teardown (the first teardown-principal) fails; teardown must continue past it.
        invoker.Failures.set('org-operators teardown-principal', [new ActInvocationError({ Action: 'platform.org-operators.teardown-principal', Kind: 'queued' })]);
        const log = logger();
        await subject.Teardown(log.Log);

        assert.deepEqual(invoker.Keys(), [
            'org-operators teardown-principal',
            'org-operators teardown-principal',
            'tenant-realm deregister-login-client',
            'tenant deregister-broker',
            'tenant delete',
        ]);
        assert.deepEqual(invoker.CallN('org-operators teardown-principal', 0).Params, { id: Tenant, principalId: 'e2e-fedlogin-e2e-abc' });
        assert.deepEqual(invoker.CallN('org-operators teardown-principal', 1).Params, { id: Tenant, principalId: 'e2e-fedlogin-e2e-op' });
        assert.deepEqual(invoker.Call('tenant-realm deregister-login-client').Params, { id: Tenant, clientId: 'e2e-fedlogin-run-1' });
        assert.ok(log.Text().includes('teardown step failed'));

        invoker.Calls.length = 0;
        await subject.Teardown(logger().Log);
        assert.deepEqual(invoker.Keys(), []);
    });

    it('tears down nothing when the tenant was never created', async () =>
    {
        const invoker = new FakeInvoker();
        invoker.Failures.set('tenant create', [new ActInvocationError({ Action: 'platform.tenant.create', Kind: 'refused' })]);
        const subject = provisioner(invoker);
        await assert.rejects(subject.Provision(target(), 'run-1', logger().Log), ActInvocationError);
        await subject.Teardown(logger().Log);
        assert.deepEqual(invoker.Keys(), ['tenant create']);
    });

    it('removes a leftover tenant on a conflict and retries the create once', async () =>
    {
        const invoker = new FakeInvoker();
        invoker.Failures.set('tenant create', [new ActInvocationError({ Action: 'platform.tenant.create', Status: 409 })]);
        await provisioner(invoker).Provision(target(), 'run-1', logger().Log);
        assert.deepEqual(invoker.Keys().slice(0, 4), ['tenant create', 'tenant deregister-broker', 'tenant delete', 'tenant create']);
    });
});

describe('ProcessActInvoker', () =>
{
    it('builds argv with params and keeps the body on stdin', () =>
    {
        assert.deepEqual(ProcessActInvoker.BuildArgs('frontdoor', 'tenant-realm', 'register-login-client', { id: Tenant }, true, 60),
            ['frontdoor', 'tenant-realm', 'register-login-client', '--param', `id=${Tenant}`, '--body-file', '-', '--wait', '--timeout', '60']);
        assert.ok(!ProcessActInvoker.BuildArgs('frontdoor', 'tenant', 'delete', { id: Tenant }, false, 60).includes('--body-file'));
    });

    it('returns status and body for an executed outcome', () =>
    {
        const stdout = JSON.stringify({ kind: 'executed', status: 201, body: { a: 1 } });
        assert.deepEqual(ProcessActInvoker.Interpret('tenant', 'create', 0, stdout, ''), { Status: 201, Body: { a: 1 } });
    });

    it('throws for a refused outcome without echoing the body', () =>
    {
        const stdout = JSON.stringify({ kind: 'refused', reason: 'ceiling', status: 403, body: { secret: 'client-secret-S' } });
        assert.throws(() => ProcessActInvoker.Interpret('org-operators', 'seed', 2, stdout, ''), (e: Error) =>
            e instanceof ActInvocationError && e.Kind === 'refused' && e.message.includes('platform.org-operators.seed')
            && e.message.includes('reason=ceiling') && !e.message.includes('client-secret-S'));
    });

    it('reads the console status from stderr when no outcome was printed, without echoing either stream', () =>
    {
        const stderr = 'ConsoleCallError: ConsoleClient: unexpected console status 409\n';
        assert.throws(() => ProcessActInvoker.Interpret('tenant', 'create', 1, 'client-secret-S', stderr), (e: Error) =>
            e instanceof ActInvocationError && e.Status === 409 && !e.message.includes('client-secret-S'));
    });
});

describe('act provisioner wiring', () =>
{
    it('is selected ahead of the other provisioners when the console is named', () =>
    {
        const selected = FederatedLoginSuite.Provisioner('run-1', env({ [FederationEnvVar.Console]: 'frontdoor', PRAGMATIC_E2E_FEDERATION_PLAN: 'plan.json' }));
        assert.ok(selected instanceof ActFederationProvisioner);
    });

    it('names every missing variable', () =>
    {
        assert.throws(() => FederationRunConfig.FromEnv({ [FederationEnvVar.SkipProvision]: 'false' }), (e: Error) =>
            e instanceof FederationConfigError && e.message.includes(FederationEnvVar.TenantIdpAdminToken) && e.message.includes(FederationEnvVar.HiveId));
    });
});
