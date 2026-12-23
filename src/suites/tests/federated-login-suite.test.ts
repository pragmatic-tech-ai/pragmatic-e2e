import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FederatedLoginSuite } from '../federated-login-suite.js';
import { RunLogger } from '../../logging/run-logger.js';
import { ResolvedTarget } from '../../targets/resolved-target.js';
import { TargetProfile } from '../../targets/target-profile.js';
import { FederationPlan, FederationProvisioner } from '../../identity/federation-provisioner.js';
import { Credentials, LoginDriver, LoginResult, RealmEndpoint } from '../../identity/oidc-login-client.js';
import { IdTokenClaims } from '../../identity/token-claims.js';

const runId = 'run-xyz';
const tenantRealm: RealmEndpoint = { IssuerBase: 'https://idp.test', Realm: 'tenant-1' };

function basePlan(overrides: Partial<FederationPlan> = {}): FederationPlan
{
    return {
        RunId: runId,
        TestTenant: `e2e-test-${runId}`,
        TenantRealm: tenantRealm,
        ParentRealm: { IssuerBase: 'https://login.test', Realm: 'org-pragmatic' },
        ClientId: 'console', ClientSecret: 's', RedirectUri: 'https://console.test/cb',
        OperatorGroup: `/tenant-admins/${tenantRealm.Realm}`,
        GroupMappedRealms: ['tenant-1'],
        Operator: { Email: 'op@x', Password: 'p' },
        PlainPrincipal: { Email: 'plain@x', Password: 'p' },
        BreakGlassOwner: { Email: 'owner@x', Password: 'p' },
        ...overrides,
    };
}

function claims(roles: string[], groups: string[], sub: string): IdTokenClaims
{
    return { sub, roles, appRoles: {}, groups, raw: {} };
}

class FakeProvisioner implements FederationProvisioner
{
    public provisioned = 0;
    public toreDown = 0;

    public constructor(private readonly plan: FederationPlan)
    {
    }

    public async Provision(): Promise<FederationPlan>
    {
        this.provisioned++;
        return this.plan;
    }

    public async Teardown(): Promise<void>
    {
        this.toreDown++;
    }
}

/** Returns a canned login result keyed by the account email. */
class FakeLogin implements LoginDriver
{
    public constructor(private readonly byEmail: Map<string, LoginResult>)
    {
    }

    public async LoginFederated(_realm: RealmEndpoint, _client: unknown, credentials: Credentials): Promise<LoginResult>
    {
        return this.Result(credentials);
    }

    public async LoginLocal(_realm: RealmEndpoint, _client: unknown, credentials: Credentials): Promise<LoginResult>
    {
        return this.Result(credentials);
    }

    private Result(credentials: Credentials): LoginResult
    {
        const result = this.byEmail.get(credentials.Email);
        if (result === undefined)
        {
            throw new Error(`no scripted login for ${credentials.Email}`);
        }
        return result;
    }
}

function result(roles: string[], groups: string[], sub: string): LoginResult
{
    return { IdToken: 'id', AccessToken: 'at', Claims: claims(roles, groups, sub) };
}

function target(): ResolvedTarget
{
    const profile: TargetProfile = {
        name: 'e2e', tenant: 'e2e-tenant', environment: 'env', graphWs: 'wss://g/ws', consoleApi: 'https://c/api', secrets: {},
    };
    return new ResolvedTarget(profile, {});
}

function logger(): RunLogger
{
    return new RunLogger(join(mkdtempSync(join(tmpdir(), 'e2e-fl-')), 'run.log'));
}

function suiteWith(plan: FederationPlan, logins: Map<string, LoginResult>): { suite: FederatedLoginSuite; provisioner: FakeProvisioner }
{
    const provisioner = new FakeProvisioner(plan);
    const suite = new FederatedLoginSuite(target(), runId, provisioner, new FakeLogin(logins));
    return { suite, provisioner };
}

async function runCase(suite: FederatedLoginSuite, name: string): Promise<void>
{
    const test = suite.Tests().find((t) => t.Name.startsWith(name));
    assert.ok(test, `case ${name} exists`);
    await test!.Run(logger());
}

const happyLogins = (): Map<string, LoginResult> => new Map([
    ['op@x', result(['admin'], [`/tenant-admins/${tenantRealm.Realm}`], 'op')],
    ['plain@x', result([], [], 'plain')],
    ['owner@x', result(['admin'], [], 'owner')],
]);

describe('FederatedLoginSuite', () =>
{
    it('all four assertions pass against a correct federation plan', async () =>
    {
        const { suite, provisioner } = suiteWith(basePlan(), happyLogins());
        await suite.Setup(logger());
        assert.equal(provisioner.provisioned, 1);
        for (const name of ['A-', 'B-', 'C-', 'D-'])
        {
            await runCase(suite, name);
        }
        await suite.Teardown(logger());
        assert.equal(provisioner.toreDown, 1);
    });

    it('A fails when the federated operator does not receive admin', async () =>
    {
        const logins = happyLogins();
        logins.set('op@x', result([], [`/tenant-admins/${tenantRealm.Realm}`], 'op'));
        const { suite } = suiteWith(basePlan(), logins);
        await suite.Setup(logger());
        await assert.rejects(runCase(suite, 'A-'), /did not receive 'admin'/);
    });

    it('A fails when the operator token is missing its group', async () =>
    {
        const logins = happyLogins();
        logins.set('op@x', result(['admin'], [], 'op'));
        const { suite } = suiteWith(basePlan(), logins);
        await suite.Setup(logger());
        await assert.rejects(runCase(suite, 'A-'), /did not carry group/);
    });

    it('B fails when a principal in no group is granted admin (implicit admin)', async () =>
    {
        const logins = happyLogins();
        logins.set('plain@x', result(['admin'], [], 'plain'));
        const { suite } = suiteWith(basePlan(), logins);
        await suite.Setup(logger());
        await assert.rejects(runCase(suite, 'B-'), /received 'admin'/);
    });

    it('D fails when the operator group is not tenant-scoped', async () =>
    {
        const { suite } = suiteWith(basePlan({ OperatorGroup: '/operators' }), happyLogins());
        await suite.Setup(logger());
        await assert.rejects(runCase(suite, 'D-'), /not tenant-scoped/);
    });

    it('D fails when the operator group is mapped beyond the test tenant (e.g. staff)', async () =>
    {
        const { suite } = suiteWith(basePlan({ GroupMappedRealms: ['tenant-1', 'staff'] }), happyLogins());
        await suite.Setup(logger());
        await assert.rejects(runCase(suite, 'D-'), /must map only into the test tenant realm/);
    });

    it('a test run before Setup fails loudly (plan unset)', async () =>
    {
        const { suite } = suiteWith(basePlan(), happyLogins());
        await assert.rejects(runCase(suite, 'A-'), /Setup did not complete/);
    });

    it('Create refuses when the run context has no target', () =>
    {
        assert.throws(() => FederatedLoginSuite.Create({ Target: null, RunId: runId }), /requires a target/);
    });

    it('Create wires the external plan provisioner when the plan env names a file', async () =>
    {
        const file = join(mkdtempSync(join(tmpdir(), 'e2e-plan-')), 'plan.json');
        writeFileSync(file, JSON.stringify(basePlan()), 'utf8');
        process.env.PRAGMATIC_E2E_FEDERATION_PLAN = file;
        try
        {
            const suite = FederatedLoginSuite.Create({ Target: target(), RunId: runId });
            await suite.Setup(logger());
            for (const name of ['A-', 'B-', 'C-', 'D-'])
            {
                assert.ok(suite.Tests().find((t) => t.Name.startsWith(name)));
            }
        }
        finally
        {
            delete process.env.PRAGMATIC_E2E_FEDERATION_PLAN;
        }
    });
});
