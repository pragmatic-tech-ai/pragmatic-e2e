import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { ActExecuted, ActInvoker } from '../../federation/act-invoker.js';
import { RunLogger } from '../../logging/run-logger.js';
import { ResolvedTarget } from '../../targets/resolved-target.js';
import { TargetProfile } from '../../targets/target-profile.js';
import { ActJourneyProvisioner, JourneyRunConfig, UnavailableJourneyProvisioner } from '../journey-provisioner.js';

interface Call
{
    area: string;
    verb: string;
    params: Record<string, string>;
    body: unknown;
}

/** Records every governed action and answers each with a canned body keyed by `area/verb`. */
class FakeInvoker implements ActInvoker
{
    public readonly calls: Call[] = [];

    public async Invoke(area: string, verb: string, params: Record<string, string>, body: unknown): Promise<ActExecuted>
    {
        this.calls.push({ area, verb, params, body });
        return { Status: 200, Body: FakeInvoker.Body(area, verb) };
    }

    public callOf(area: string, verb: string): Call | undefined
    {
        return this.calls.find((c) => c.area === area && c.verb === verb);
    }

    private static Body(area: string, verb: string): unknown
    {
        if (area === 'environment' && verb === 'create')
        {
            return { environment: 'journey1-run-j1', hiveId: 'hive-1', intentId: 'int-env' };
        }
        if (area === 'graphs' && verb === 'create')
        {
            return { tenantId: 't', hiveId: 'hive-1', environment: 'journey1-run-j1', graph: 'journey-graph', intentId: 'int-graph' };
        }
        if (area === 'tenant-realm' && verb === 'register-login-client')
        {
            return { clientId: 'login-client', secret: 'sek', redirectUris: ['https://cb.test/callback'] };
        }
        if (area === 'tenant-realm' && verb === 'reset-owner-password')
        {
            return { ownerPassword: 'owner-pw' };
        }
        if (area === 'placement' && verb === 'request')
        {
            return { id: 'plc-1', tenantId: 'journey-1-e2e', clientId: 'journey-client', state: 'placed', label: 'journey-1-e2e-ab34' };
        }
        return {};
    }
}

const profile: TargetProfile = {
    name: 'autonomous-e2e-journey',
    tenant: 'journey-1-e2e',
    environment: 'dev',
    graphWs: 'wss://journey-1-e2e.hives.test/ws',
    consoleApi: 'https://journey-1-e2e.hives.test/api',
    secrets: {},
};

const config: JourneyRunConfig = {
    Console: 'console',
    ClientId: 'journey-client',
    TenantIdpPublicIssuerBase: 'https://journey-1-e2e-idp.hives.test',
    EmailDomain: 'test',
    TimeoutSeconds: 300,
};

function logger(): RunLogger
{
    return new RunLogger(join(mkdtempSync(join(tmpdir(), 'jp-')), 'run.log'));
}

describe('ActJourneyProvisioner', () =>
{
    it('creates a tagged tenant, env and graph, then builds the plan from the realm responses', async () =>
    {
        const invoker = new FakeInvoker();
        const provisioner = new ActJourneyProvisioner(invoker, config);

        const plan = await provisioner.Provision(new ResolvedTarget(profile, {}), 'run-j1', logger());

        const create = invoker.callOf('tenant', 'create');
        assert.ok(create);
        assert.deepEqual((create.body as Record<string, unknown>)['tags'], ['temporary', 'teardown']);
        assert.equal((create.body as Record<string, unknown>)['id'], 'journey-1-e2e');
        assert.equal((create.body as Record<string, unknown>)['clientId'], 'journey-client');
        assert.equal((create.body as Record<string, unknown>)['ownerEmail'], 'owner@journey-1-e2e.test');

        // The environment and graph are created through the governed actions.
        assert.ok(invoker.callOf('environment', 'create'));
        assert.ok(invoker.callOf('graphs', 'create'));
        assert.equal(invoker.callOf('tenant-realm', 'register-login-client')?.params['id'], 'journey-1-e2e');
        assert.equal(invoker.callOf('placement', 'request')?.params['id'], 'journey-1-e2e');

        assert.equal(plan.Tenant, 'journey-1-e2e');
        assert.equal(plan.Environment, 'journey1-run-j1');
        assert.equal(plan.GraphName, 'journey-graph');
        assert.equal(plan.GraphWsUrl, 'wss://journey-1-e2e-ab34.hives.test/ws?environment=journey1-run-j1');
        assert.deepEqual(plan.LoginClient, { ClientId: 'login-client', ClientSecret: 'sek', RedirectUri: 'https://cb.test/callback' });
        // The Owner authenticates at the placement-assigned serving host, not the tenant-id placeholder: with no
        // ownerEmail in the reset response, the login email falls back to owner@<servingLabel>.<domain>.
        assert.equal(plan.Owner.Email, 'owner@journey-1-e2e-ab34.test');
        assert.equal(plan.Owner.Password, 'owner-pw');
        assert.equal(plan.TenantRealm.Realm, 'journey-1-e2e');
        // The tenant IdP host is placement-assigned too: issuer base is rebuilt as <servingLabel>-idp.<zone>.
        assert.equal(plan.TenantRealm.IssuerBase, 'https://journey-1-e2e-ab34-idp.hives.test');
    });

    it('prefers the owner email reported by reset-owner-password over the serving-host fallback', async () =>
    {
        class WithOwnerEmail extends FakeInvoker
        {
            public override async Invoke(area: string, verb: string, params: Record<string, string>, body: unknown): Promise<ActExecuted>
            {
                const executed = await super.Invoke(area, verb, params, body);
                if (area === 'tenant-realm' && verb === 'reset-owner-password')
                {
                    return { Status: 200, Body: { ownerPassword: 'owner-pw', ownerEmail: 'owner@authoritative.example' } };
                }
                return executed;
            }
        }
        const invoker = new WithOwnerEmail();
        const provisioner = new ActJourneyProvisioner(invoker, config);

        const plan = await provisioner.Provision(new ResolvedTarget(profile, {}), 'run-j1', logger());

        assert.equal(plan.Owner.Email, 'owner@authoritative.example');
    });

    it('deletes the tenant with cascade on teardown, and only what it created', async () =>
    {
        const invoker = new FakeInvoker();
        const provisioner = new ActJourneyProvisioner(invoker, config);

        // Teardown before Provision deletes nothing.
        await provisioner.Teardown(logger());
        assert.equal(invoker.callOf('tenant', 'delete'), undefined);

        await provisioner.Provision(new ResolvedTarget(profile, {}), 'run-j1', logger());
        await provisioner.Teardown(logger());

        const del = invoker.callOf('tenant', 'delete');
        assert.ok(del);
        assert.equal(del.params['id'], 'journey-1-e2e');
        assert.deepEqual(del.body, { cascade: true });
    });

    it('FromEnv returns the fail-closed stub when no console is configured', () =>
    {
        assert.ok(ActJourneyProvisioner.FromEnv({}) instanceof UnavailableJourneyProvisioner);
    });

    it('FromEnv builds the act provisioner when the console and run config are set', () =>
    {
        const built = ActJourneyProvisioner.FromEnv({
            PRAGMATIC_E2E_JOURNEY_CONSOLE: 'console',
            PRAGMATIC_E2E_JOURNEY_CLIENT_ID: 'journey-client',
            PRAGMATIC_E2E_JOURNEY_PUBLIC_ISSUER_BASE: 'https://idp.test',
            PRAGMATIC_E2E_JOURNEY_EMAIL_DOMAIN: 'test',
        });
        assert.ok(built instanceof ActJourneyProvisioner);
    });

    it('UnavailableJourneyProvisioner refuses to provision (fail-closed)', async () =>
    {
        await assert.rejects(new UnavailableJourneyProvisioner().Provision(), /not configured/);
    });
});
