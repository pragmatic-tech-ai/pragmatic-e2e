import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { SuiteRunner } from '../suite-runner.js';
import { RunDirectory } from '../../runs/run-directory.js';
import { ResultBuilder, RunStatus, TestStatus } from '../../runs/result.js';

describe('SuiteRunner', () =>
{
    it('records a thrown test as failed and the run as failed', async () =>
    {
        const dir = RunDirectory.Create(mkdtempSync(join(tmpdir(), 'e2e-sr-')));
        const suite = {
            Name: 's',
            Tests: () => [
                { Name: 'ok', Run: async () => {} },
                { Name: 'bad', Run: async () => { throw new Error('nope'); } },
            ],
        };
        const result = await new SuiteRunner(dir).Run(suite);
        assert.equal(result.status, RunStatus.Failed);
        assert.equal(result.tests[1]!.status, TestStatus.Failed);
        assert.equal(result.tests[1]!.failure, 'nope');
        assert.equal(result.tests[0]!.failure, null);
        assert.deepEqual(ResultBuilder.Validate(result), []);
    });
});
