import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { SuiteRunner } from '../suite-runner.js';
import { TestSuite } from '../test-case.js';
import { Cli } from '../../cli/cli.js';
import { RunDirectory } from '../../runs/run-directory.js';
import { RunStatus, TestStatus } from '../../runs/result.js';

class Harness
{
    public static Root(): string
    {
        return mkdtempSync(join(tmpdir(), 'e2e-h-'));
    }
}

describe('harness', () =>
{
    it('a timed-out test is failed and does not hang the run', async () =>
    {
        const dir = RunDirectory.Create(Harness.Root());
        const events: string[] = [];
        const suite: TestSuite = {
            Name: 's',
            Tests: () => [
                { Name: 'hang', TimeoutMs: 50, Run: () => new Promise<void>(() => {}), Teardown: async () => { events.push('td'); } },
                { Name: 'after', Run: async () => {} },
            ],
        };
        const result = await new SuiteRunner(dir).Run(suite);
        assert.equal(result.status, RunStatus.Failed);
        assert.equal(result.tests[0]!.status, TestStatus.Failed);
        assert.match(result.tests[0]!.failure!, /timed out after 50ms/);
        assert.equal(result.tests[1]!.status, TestStatus.Passed);
        assert.deepEqual(events, ['td']);
        assert.match(readFileSync(join(dir.Path, result.tests[0]!.log), 'utf8'), /timed out/);
    });

    it('suite default timeout applies and hooks run in order', async () =>
    {
        const dir = RunDirectory.Create(Harness.Root());
        const events: string[] = [];
        const suite: TestSuite = {
            Name: 's',
            TestTimeoutMs: 30,
            Setup: async () => { events.push('suite-setup'); },
            Teardown: async () => { events.push('suite-teardown'); },
            Tests: () => [
                { Name: 'a', Setup: async () => { events.push('a-setup'); }, Run: async () => { events.push('a'); }, Teardown: async () => { events.push('a-td'); } },
                { Name: 'b', Run: () => new Promise<void>(() => {}) },
            ],
        };
        const result = await new SuiteRunner(dir).Run(suite);
        assert.deepEqual(events, ['suite-setup', 'a-setup', 'a', 'a-td', 'suite-teardown']);
        assert.equal(result.tests[1]!.status, TestStatus.Failed);
    });

    it('stop mid-run aborts, skips remaining tests and runs teardown', async () =>
    {
        const dir = RunDirectory.Create(Harness.Root());
        const events: string[] = [];
        const cleanup = { Cleanup: async () => { events.push('cleanup'); } };
        const suite: TestSuite = {
            Name: 's',
            Teardown: async () => { events.push('suite-teardown'); },
            Tests: () => [
                { Name: 'one', Run: async () => { await new Cli(() => {}, join(dir.Path, '..')).Execute(['stop', dir.RunId]); } },
                { Name: 'two', Run: async () => { events.push('two-ran'); } },
            ],
        };
        const result = await new SuiteRunner(dir, 'unset', undefined, { Cleanup: cleanup }).Run(suite);
        assert.equal(result.status, RunStatus.Aborted);
        assert.equal(result.tests[0]!.status, TestStatus.Passed);
        assert.equal(result.tests[1]!.status, TestStatus.Skipped);
        assert.deepEqual(events, ['suite-teardown', 'cleanup']);
    });

    it('teardown runs when a suite throws (crash path) and marks the run error', async () =>
    {
        const dir = RunDirectory.Create(Harness.Root());
        const events: string[] = [];
        const suite: TestSuite = {
            Name: 's',
            Teardown: async () => { events.push('suite-teardown'); },
            Tests: () => { throw new Error('boom'); },
        };
        const result = await new SuiteRunner(dir, 'unset', undefined, { Cleanup: { Cleanup: async () => { events.push('cleanup'); } } }).Run(suite);
        assert.equal(result.status, RunStatus.Error);
        assert.deepEqual(events, ['suite-teardown', 'cleanup']);
        assert.ok(existsSync(join(dir.Path, 'result.json')));
    });

    it('a failing teardown does not skip cleanup and errors an otherwise passing run', async () =>
    {
        const dir = RunDirectory.Create(Harness.Root());
        const events: string[] = [];
        const suite: TestSuite = {
            Name: 's',
            Teardown: async () => { throw new Error('td-bad'); },
            Tests: () => [{ Name: 'ok', Run: async () => {} }],
        };
        const result = await new SuiteRunner(dir, 'unset', undefined, { Cleanup: { Cleanup: async () => { events.push('cleanup'); } } }).Run(suite);
        assert.equal(result.status, RunStatus.Error);
        assert.deepEqual(events, ['cleanup']);
    });

    it('status reflects running vs finished; stop on a finished run is a no-op', async () =>
    {
        const root = Harness.Root();
        const dir = RunDirectory.Create(root);
        const out: string[] = [];
        const cli = new Cli((l) => out.push(l), root);
        assert.equal(await cli.Execute(['status', dir.RunId]), 0);
        assert.equal(out.pop(), 'running');
        const suite: TestSuite = { Name: 's', Tests: () => [{ Name: 'ok', Run: async () => {} }] };
        await new SuiteRunner(dir).Run(suite);
        assert.equal(await cli.Execute(['status', dir.RunId]), 0);
        assert.equal(JSON.parse(out.pop()!).status, 'passed');
        assert.equal(await cli.Execute(['stop', dir.RunId]), 0);
        assert.match(out.pop()!, /already finished/);
        assert.equal(await cli.Execute(['status', '../etc']), 2);
    });
});
