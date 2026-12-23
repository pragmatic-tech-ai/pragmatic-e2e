import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { RunDirectory } from '../run-directory.js';
import { ResultBuilder, RunMode, RunStatus, TestStatus } from '../result.js';

class Fixture
{
    public static Root(): string
    {
        return mkdtempSync(join(tmpdir(), 'e2e-rd-'));
    }
}

describe('RunDirectory', () =>
{
    it('creates runs/<run-id>/ with timestamp + random id', () =>
    {
        const dir = RunDirectory.Create(Fixture.Root(), new Date('2026-12-15T06:57:01Z'));
        assert.match(dir.RunId, /^20261215-065701-[0-9a-f]{4}$/);
        assert.ok(existsSync(dir.Path));
        assert.notEqual(RunDirectory.NewRunId(new Date()), RunDirectory.NewRunId(new Date()));
    });

    it('honours an explicit, filesystem-safe run-id override from the environment', () =>
    {
        const dir = RunDirectory.Create(Fixture.Root(), new Date(), { PRAGMATIC_E2E_RUN_ID: 'fed-abc123' });
        assert.equal(dir.RunId, 'fed-abc123');
        assert.throws(() => RunDirectory.Create(Fixture.Root(), new Date(), { PRAGMATIC_E2E_RUN_ID: 'bad id/slash' }), /invalid/);
    });

    it('writes JSON-line run.log and mirrors per-test logs into it', () =>
    {
        const dir = RunDirectory.Create(Fixture.Root());
        dir.Logger.Info('hello', { a: 1 });
        dir.TestLogger('suite/t1').Warn('inside test');
        const run = readFileSync(join(dir.Path, 'run.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
        assert.equal(run[0].level, 'info');
        assert.equal(run[0].message, 'hello');
        assert.equal(run[0].a, 1);
        assert.equal(run[1].test, 'suite/t1');
        const test = JSON.parse(readFileSync(join(dir.Path, 'suite', 't1.log'), 'utf8').trim());
        assert.equal(test.message, 'inside test');
        assert.equal(test.level, 'warn');
    });

    it('writes a result.json that matches the schema exactly', () =>
    {
        const dir = RunDirectory.Create(Fixture.Root());
        const tests = [
            { name: 's/a', status: TestStatus.Passed, durationMs: 5, log: 's/a.log', failure: null },
            { name: 's/b', status: TestStatus.Failed, durationMs: 7, log: 's/b.log', failure: 'boom' },
        ];
        const result = ResultBuilder.Build(dir.RunId, 'unset', RunMode.Attach, new Date(), new Date(), RunStatus.Failed, tests);
        const file = dir.WriteResult(result);
        const parsed = JSON.parse(readFileSync(file, 'utf8'));
        assert.deepEqual(ResultBuilder.Validate(parsed), []);
        assert.deepEqual(parsed.counts, { total: 2, passed: 1, failed: 1, skipped: 0 });
        assert.equal(parsed.schema, 1);
        assert.equal(parsed.runId, dir.RunId);
    });

    it('rejects an invalid result', () =>
    {
        assert.ok(ResultBuilder.Validate({ schema: 2 }).length > 0);
        assert.ok(ResultBuilder.Validate(null).length > 0);
    });
});
