import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { JourneySeed, JourneySeedError } from '../journey-seed.js';

describe('JourneySeed', () =>
{
    it('parses a non-empty array of compiled packages', () =>
    {
        const packages = JourneySeed.Parse('[{"id":"pkg","version":"1.0.0","modelJson":"{}"}]');
        assert.equal(packages.length, 1);
        assert.deepEqual(packages[0], { Id: 'pkg', Version: '1.0.0', ModelJson: '{}' });
    });

    it('rejects a non-array, an empty array and malformed JSON', () =>
    {
        assert.throws(() => JourneySeed.Parse('{}'), JourneySeedError);
        assert.throws(() => JourneySeed.Parse('[]'), JourneySeedError);
        assert.throws(() => JourneySeed.Parse('not json'), JourneySeedError);
    });

    it('rejects a package missing a non-empty id, version or modelJson', () =>
    {
        assert.throws(() => JourneySeed.Parse('[{"id":"","version":"1","modelJson":"{}"}]'), /seed package 0/);
        assert.throws(() => JourneySeed.Parse('[{"id":"p","version":"1"}]'), /seed package 0/);
    });

    it('FromEnv refuses when the seed file is not configured', () =>
    {
        assert.throws(() => JourneySeed.FromEnv({}), /not configured/);
    });
});
