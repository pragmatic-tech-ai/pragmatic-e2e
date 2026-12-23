import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { StaffGuard } from '../staff-guard.js';
import { TargetConfigError, TargetProfiles } from '../target-profiles.js';

const Config = (profileOverride: Record<string, unknown> = {}): string => JSON.stringify({
    allowedTargetTenants: ['e2e-t'],
    staffTenants: ['staff-t'],
    profiles: [{
        name: 'e2e', tenant: 'e2e-t', environment: 'env', graphWs: 'wss://x.invalid/ws',
        consoleApi: 'https://x.invalid/api', secrets: { cred: 'E2E_CRED' }, ...profileOverride,
    }],
});

describe('TargetProfiles', () =>
{
    it('loads the checked-in config and the guard refuses its staff fixture', () =>
    {
        const profiles = TargetProfiles.Load('config/targets.json');
        const guard = StaffGuard.FromProfiles(profiles);
        guard.CheckTarget(profiles.Find('e2e'));
        assert.throws(() => guard.CheckTarget(profiles.Find('staff-guard-fixture')), /staff/);
        assert.throws(() => guard.CheckTarget(profiles.Find('nope')), /unknown/);
    });

    it('parses a valid config', () =>
    {
        assert.deepEqual(TargetProfiles.Parse(Config()).Names(), ['e2e']);
    });

    it('rejects a profile carrying a secret value without echoing it', () =>
    {
        assert.throws(() => TargetProfiles.Parse(Config({ secrets: { cred: 'hunter2-s3cret!' } })),
            (e: Error) => e instanceof TargetConfigError && /not a secret value/.test(e.message) && !e.message.includes('hunter2'));
        assert.throws(() => TargetProfiles.Parse(Config({ password: 'x' })), /unknown key 'password'/);
        assert.throws(() => TargetProfiles.Parse(Config({ consoleApi: 'https://u:p@x.invalid/api' })), /credentials/);
        assert.throws(() => TargetProfiles.Parse(Config({ graphWs: 'wss://x.invalid/ws?token=abc' })), /credentials/);
    });

    it('rejects bad shape, duplicates, empty staff list and bad JSON', () =>
    {
        assert.throws(() => TargetProfiles.Parse(Config({ tenant: '' })), /tenant/);
        assert.throws(() => TargetProfiles.Parse(Config({ graphWs: 'https://x.invalid' })), /graphWs/);
        assert.throws(() => TargetProfiles.Parse('{'), TargetConfigError);
        assert.throws(() => TargetProfiles.Parse('[]'), TargetConfigError);
        const dup = JSON.parse(Config());
        dup.profiles.push(dup.profiles[0]);
        assert.throws(() => TargetProfiles.Parse(JSON.stringify(dup)), /duplicates/);
        const noStaff = JSON.parse(Config());
        noStaff.staffTenants = [];
        assert.throws(() => TargetProfiles.Parse(JSON.stringify(noStaff)), /staffTenants/);
        assert.throws(() => TargetProfiles.Load('config/missing.json'), TargetConfigError);
    });
});
