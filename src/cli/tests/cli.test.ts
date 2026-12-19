import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Cli } from '../cli.js';
import { ResultBuilder } from '../../runs/result.js';

describe('Cli', () =>
{
    it('`run self-test` produces a valid result.json and logs', async () =>
    {
        const root = mkdtempSync(join(tmpdir(), 'e2e-cli-'));
        const lines: string[] = [];
        const code = await new Cli((l) => lines.push(l), root).Execute(['run', 'self-test']);
        assert.equal(code, 0);
        const [id] = readdirSync(root);
        const result = JSON.parse(readFileSync(join(root, id!, 'result.json'), 'utf8'));
        assert.deepEqual(ResultBuilder.Validate(result), []);
        assert.equal(result.status, 'passed');
        assert.equal(result.target, 'unset');
        assert.equal(result.mode, 'attach');
        assert.equal(result.counts.total, 2);
        for (const t of result.tests)
        {
            assert.ok(readFileSync(join(root, id!, t.log), 'utf8').length > 0);
        }
        assert.ok(readFileSync(join(root, id!, 'run.log'), 'utf8').includes('run finished'));
        assert.ok(lines.some((l) => l.includes(id!)));
    });

    it('rejects unknown suites and unknown run ids', async () =>
    {
        const out: string[] = [];
        const cli = new Cli((l) => out.push(l), mkdtempSync(join(tmpdir(), 'e2e-cli-')));
        assert.equal(await cli.Execute(['run', 'nope']), 2);
        assert.equal(await cli.Execute(['status', 'x']), 2);
        assert.equal(await cli.Execute(['stop', '20260101-000000-abcd']), 2);
        assert.ok(out.some((l) => l.includes('unknown run')));
    });

    it('refuses staff and unknown targets before running; writes an error result.json', async () =>
    {
        for (const target of ['staff-guard-fixture', 'nope', ''])
        {
            const root = mkdtempSync(join(tmpdir(), 'e2e-cli-'));
            const out: string[] = [];
            const code = await new Cli((l) => out.push(l), root).Execute(['run', 'self-test', '--target', target]);
            assert.equal(code, 3);
            const [id] = readdirSync(root);
            const result = JSON.parse(readFileSync(join(root, id!, 'result.json'), 'utf8'));
            assert.deepEqual(ResultBuilder.Validate(result), []);
            assert.equal(result.status, 'error');
            assert.equal(result.target, target);
            assert.equal(result.counts.total, 0);
            assert.ok(out.some((l) => l.startsWith('refused:')));
        }
    });

    it('refuses when the target config is unreadable (fail-closed)', async () =>
    {
        const root = mkdtempSync(join(tmpdir(), 'e2e-cli-'));
        const code = await new Cli(() => {}, root, join(root, 'missing.json')).Execute(['run', 'self-test', '--target', 'e2e']);
        assert.equal(code, 3);
    });

    it('refuses a target-requiring suite with no --target', async () =>
    {
        const root = mkdtempSync(join(tmpdir(), 'e2e-cli-'));
        const out: string[] = [];
        const code = await new Cli((l) => out.push(l), root).Execute(['run', 'federated-login']);
        assert.equal(code, 3);
        assert.ok(out.some((l) => l.startsWith('refused:') && l.includes('requires --target')));
    });

    it('accepts a target for federated-login but ends in error until provisioning is wired', async () =>
    {
        const root = mkdtempSync(join(tmpdir(), 'e2e-cli-'));
        const code = await new Cli(() => {}, root).Execute(['run', 'federated-login', '--target', 'e2e']);
        assert.equal(code, 1);
        const [id] = readdirSync(root);
        const result = JSON.parse(readFileSync(join(root, id!, 'result.json'), 'utf8'));
        assert.deepEqual(ResultBuilder.Validate(result), []);
        assert.equal(result.status, 'error');
        assert.equal(result.target, 'e2e');
    });

    it('runs an allowlisted target and threads its name into result.json', async () =>
    {
        const root = mkdtempSync(join(tmpdir(), 'e2e-cli-'));
        const code = await new Cli(() => {}, root).Execute(['run', 'self-test', '--target', 'e2e']);
        assert.equal(code, 0);
        const [id] = readdirSync(root);
        assert.equal(JSON.parse(readFileSync(join(root, id!, 'result.json'), 'utf8')).target, 'e2e');
    });
});
