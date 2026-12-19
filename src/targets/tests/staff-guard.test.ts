import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { StaffGuard, StaffGuardRefusal } from '../staff-guard.js';
import { TargetProfile } from '../target-profile.js';

const Profile = (tenant: string): TargetProfile => ({
    name: 'p', tenant, environment: 'env', graphWs: 'wss://x.invalid/ws', consoleApi: 'https://x.invalid/api', secrets: {},
});

describe('StaffGuard', () =>
{
    const guard = new StaffGuard(['e2e-t'], ['staff-t']);

    it('accepts an allowlisted non-staff target', () =>
    {
        guard.CheckTarget(Profile('e2e-t'));
    });

    it('refuses staff, even if mistakenly allowlisted', () =>
    {
        assert.throws(() => new StaffGuard(['staff-t'], ['staff-t']).CheckTarget(Profile('STAFF-T ')), StaffGuardRefusal);
        assert.throws(() => guard.CheckTarget(Profile('staff-t')), /staff/);
    });

    it('refuses unknown, unresolved and empty-tenant targets', () =>
    {
        assert.throws(() => guard.CheckTarget(Profile('other')), /allowlist/);
        assert.throws(() => guard.CheckTarget(undefined), /unknown or unresolved/);
        assert.throws(() => guard.CheckTarget(Profile('')), StaffGuardRefusal);
    });

    it('refuses when the staff list is empty (fail-closed)', () =>
    {
        assert.throws(() => new StaffGuard(['e2e-t'], []).CheckTarget(Profile('e2e-t')), StaffGuardRefusal);
    });

    it('replica-source seam refuses in v1', () =>
    {
        assert.throws(() => guard.CheckReplicaSource(Profile('staff-t')), /v2/);
    });
});
