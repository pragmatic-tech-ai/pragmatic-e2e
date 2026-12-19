import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { ExternalFederationProvisioner, FederationPlanError } from '../external-federation-provisioner.js';
import { FederationPlan } from '../federation-provisioner.js';
import { ResolvedTarget } from '../../targets/resolved-target.js';
import { TargetProfile } from '../../targets/target-profile.js';
import { RunLogger } from '../../logging/run-logger.js';

function plan(overrides: Partial<FederationPlan> = {}): FederationPlan
{
    return {
        RunId: 'run-1',
        TestTenant: 'e2e-fedlogin',
        TenantRealm: { IssuerBase: 'https://t.idp', Realm: 'e2e-fedlogin' },
        ParentRealm: { IssuerBase: 'https://login.test', Realm: 'org-pragmatic' },
        ClientId: 'console', ClientSecret: 's', RedirectUri: 'https://c/cb',
        OperatorGroup: '/e2e-operators-run-1',
        GroupMappedRealms: ['e2e-fedlogin'],
        Operator: { Email: 'op@x', Password: 'p' },
        PlainPrincipal: { Email: 'plain@x', Password: 'p' },
        BreakGlassOwner: { Email: 'owner@x', Password: 'p' },
        ...overrides,
    };
}

function writePlan(value: unknown): string
{
    const file = join(mkdtempSync(join(tmpdir(), 'e2e-plan-')), 'plan.json');
    writeFileSync(file, JSON.stringify(value), 'utf8');
    return file;
}

function target(): ResolvedTarget
{
    const profile: TargetProfile = { name: 'e2e', tenant: 'e2e-fedlogin', environment: 'dev', graphWs: 'wss://x/ws', consoleApi: 'https://x/api', secrets: {} };
    return new ResolvedTarget(profile, {});
}

function logger(): RunLogger
{
    return new RunLogger(join(mkdtempSync(join(tmpdir(), 'e2e-pl-')), 'run.log'));
}

describe('ExternalFederationProvisioner', () =>
{
    it('reads and returns a valid plan; teardown is a no-op', async () =>
    {
        const provisioner = new ExternalFederationProvisioner(writePlan(plan()));
        const loaded = await provisioner.Provision(target(), 'ignored', logger());
        assert.equal(loaded.TestTenant, 'e2e-fedlogin');
        assert.equal(loaded.OperatorGroup, '/e2e-operators-run-1');
        await provisioner.Teardown(logger());
    });

    it('throws for a missing file', async () =>
    {
        const provisioner = new ExternalFederationProvisioner(join(tmpdir(), 'no-such-dir', 'plan.json'));
        await assert.rejects(provisioner.Provision(target(), 'r', logger()), FederationPlanError);
    });

    it('throws for invalid JSON', async () =>
    {
        const file = join(mkdtempSync(join(tmpdir(), 'e2e-plan-')), 'plan.json');
        writeFileSync(file, '{', 'utf8');
        const provisioner = new ExternalFederationProvisioner(file);
        await assert.rejects(provisioner.Provision(target(), 'r', logger()), /not valid JSON/);
    });

    it('reports schema violations by field name', () =>
    {
        const bad = plan({ ClientSecret: '' }) as unknown as Record<string, unknown>;
        bad.Operator = { Email: 'op@x' };
        const errors = ExternalFederationProvisioner.Validate(bad);
        assert.ok(errors.some((e) => e.includes('ClientSecret')));
        assert.ok(errors.some((e) => e.includes('Operator.Password')));
    });

    it('rejects a non-object plan and a bad realm/group shape', () =>
    {
        assert.deepEqual(ExternalFederationProvisioner.Validate([]), ['plan must be an object']);
        const errors = ExternalFederationProvisioner.Validate(plan({ TenantRealm: { Realm: 'x' } as never, GroupMappedRealms: [''] }));
        assert.ok(errors.some((e) => e.includes('TenantRealm.IssuerBase')));
        assert.ok(errors.some((e) => e.includes('GroupMappedRealms')));
    });
});
