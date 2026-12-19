import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ResolvedTarget, MissingSecretError } from '../resolved-target.js';
import { TargetProfile } from '../target-profile.js';

const profile: TargetProfile = {
    name: 'e2e',
    tenant: 'e2e-tenant',
    environment: 'e2e-env',
    graphWs: 'wss://graph/ws',
    consoleApi: 'https://console/api',
    secrets: { serviceCredential: 'E2E_SERVICE_CREDENTIAL' },
};

describe('ResolvedTarget', () =>
{
    it('exposes profile coordinates', () =>
    {
        const target = new ResolvedTarget(profile, {});
        assert.equal(target.Name, 'e2e');
        assert.equal(target.Tenant, 'e2e-tenant');
        assert.equal(target.ConsoleApi, 'https://console/api');
        assert.equal(target.GraphWs, 'wss://graph/ws');
    });

    it('resolves a declared secret from the environment by its reference name', () =>
    {
        const target = new ResolvedTarget(profile, { E2E_SERVICE_CREDENTIAL: 'the-value' });
        assert.equal(target.HasSecret('serviceCredential'), true);
        assert.equal(target.Secret('serviceCredential'), 'the-value');
    });

    it('throws for an undeclared secret', () =>
    {
        const target = new ResolvedTarget(profile, { E2E_SERVICE_CREDENTIAL: 'v' });
        assert.equal(target.HasSecret('missing'), false);
        assert.throws(() => target.Secret('missing'), MissingSecretError);
    });

    it('throws when a declared secret has no value in the environment', () =>
    {
        assert.throws(() => new ResolvedTarget(profile, {}).Secret('serviceCredential'), MissingSecretError);
        assert.throws(() => new ResolvedTarget(profile, { E2E_SERVICE_CREDENTIAL: '' }).Secret('serviceCredential'), MissingSecretError);
    });
});
