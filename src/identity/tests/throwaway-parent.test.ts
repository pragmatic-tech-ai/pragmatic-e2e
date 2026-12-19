import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { RunLogger } from '../../logging/run-logger.js';
import { CommandResult, CommandRunner } from '../command-runner.js';
import { FederationPlan } from '../federation-provisioner.js';
import { ParentTargetGuard, ParentTargetRefusal } from '../parent-target.js';
import { ThrowawayParentFederationProvisioner } from '../throwaway-parent-federation-provisioner.js';
import { ThrowawayParentError, ThrowawayParentIdp } from '../throwaway-parent-idp.js';
import { ResolvedTarget } from '../../targets/resolved-target.js';

class FakeDocker implements CommandRunner
{
    public readonly Calls: string[][] = [];
    public Health = 'healthy';

    public async Run(_command: string, args: string[]): Promise<CommandResult>
    {
        this.Calls.push(args);
        if (args[0] === 'inspect')
        {
            return { ExitCode: 0, Stdout: this.Health, Stderr: '' };
        }
        if (args[0] === 'exec')
        {
            return { ExitCode: 0, Stdout: '-----BEGIN CERTIFICATE-----fake', Stderr: '' };
        }
        return { ExitCode: 0, Stdout: '', Stderr: '' };
    }

    public Verbs(): string[]
    {
        return this.Calls.map((c) => c[0] === 'network' || c[0] === 'rm' ? `${c[0]} ${c[1]}` : c[0]);
    }
}

function Logger(): RunLogger
{
    return new RunLogger(join(mkdtempSync(join(tmpdir(), 'e2e-test-')), 'run.log'), { runId: 'r' });
}

describe('ParentTargetGuard', () =>
{
    it('refuses the production parent and any subdomain of the production domain', () =>
    {
        for (const url of ['https://login.pragmatic-tech.ai', 'https://login.pragmatic-tech.ai/realms/org-pragmatic', 'https://x.y.pragmatic-tech.ai:9443', 'https://pragmatic-tech.ai.'])
        {
            assert.throws(() => ParentTargetGuard.CheckUrl(url, 'u'), ParentTargetRefusal, url);
        }
    });

    it('refuses plain http and malformed URLs', () =>
    {
        assert.throws(() => ParentTargetGuard.CheckUrl('http://localhost:7100', 'u'), ParentTargetRefusal);
        assert.throws(() => ParentTargetGuard.CheckUrl('not a url', 'u'), ParentTargetRefusal);
    });

    it('accepts a disposable parent address, and look-alike hosts are not treated as production', () =>
    {
        ParentTargetGuard.Check({ AdminUrl: 'https://localhost:7101', PublicIssuerBase: 'https://localhost:7101' });
        ParentTargetGuard.CheckUrl('https://notpragmatic-tech.ai', 'u');
    });

    it('checks both fields of a target', () =>
    {
        assert.throws(() => ParentTargetGuard.Check({ AdminUrl: 'https://localhost:1', PublicIssuerBase: 'https://login.pragmatic-tech.ai' }), ParentTargetRefusal);
    });
});

describe('ThrowawayParentIdp', () =>
{
    it('starts postgres + idp, returns a guarded target and removes everything on Stop', async () =>
    {
        const docker = new FakeDocker();
        const idp = new ThrowawayParentIdp(docker, { RunId: 'Run-1', Image: 'img:1', HealthTimeoutMs: 1000 });
        const target = await idp.Start(Logger());
        assert.match(target.PublicIssuerBase, /^https:\/\/localhost:\d+$/);
        assert.equal(target.AdminUrl, target.PublicIssuerBase);
        assert.match(target.CaPem, /BEGIN CERTIFICATE/);
        assert.ok(target.AdminToken.length >= 32);
        const run = docker.Calls.filter((c) => c[0] === 'run');
        assert.equal(run.length, 2);
        assert.ok(run[1]!.includes('img:1'));
        assert.ok(run[1]!.includes(`PRAGMATIC_IDP_BASE_URL=${target.PublicIssuerBase}`));
        await idp.Stop(Logger());
        const verbs = docker.Verbs();
        assert.deepEqual(verbs.slice(-3), ['rm -f', 'rm -f', 'network rm']);
        await idp.Stop(Logger());
        assert.equal(docker.Calls.length, verbs.length, 'second Stop is a no-op');
    });

    it('cleans up and throws when the idp never becomes healthy', async () =>
    {
        const docker = new FakeDocker();
        docker.Health = 'unhealthy';
        const idp = new ThrowawayParentIdp(docker, { RunId: 'r2', Image: 'img:1', HealthTimeoutMs: 1000 });
        await assert.rejects(() => idp.Start(Logger()), ThrowawayParentError);
        assert.ok(docker.Verbs().includes('network rm'), 'cleanup ran');
    });

    it('refuses a public host under the production domain before touching docker', async () =>
    {
        const docker = new FakeDocker();
        const idp = new ThrowawayParentIdp(docker, { RunId: 'r3', Image: 'img:1', PublicHost: 'login.pragmatic-tech.ai' });
        await assert.rejects(() => idp.Start(Logger()), ParentTargetRefusal);
        assert.equal(docker.Calls.length, 0);
    });
});

describe('ThrowawayParentFederationProvisioner', () =>
{
    const Plan = (issuer: string): FederationPlan => ({
        RunId: 'r', TestTenant: 't', TenantRealm: { IssuerBase: 'https://t', Realm: 'tr' }, ParentRealm: { IssuerBase: issuer, Realm: 'org-x' },
        ClientId: 'c', ClientSecret: 's', RedirectUri: 'https://r', OperatorGroup: '/e2e-operators-r', GroupMappedRealms: ['tr'],
        Operator: { Email: 'a@e2e.test', Password: 'p' }, PlainPrincipal: { Email: 'b@e2e.test', Password: 'p' }, BreakGlassOwner: { Email: 'o@e2e.test', Password: 'p' },
    });

    it('publishes the target 0600, waits for the plan, accepts a plan on this run\'s parent and tears the parent down', async () =>
    {
        const dir = mkdtempSync(join(tmpdir(), 'e2e-prov-'));
        const targetFile = join(dir, 'parent-target.json');
        const planFile = join(dir, 'plan.json');
        const docker = new FakeDocker();
        const idp = new ThrowawayParentIdp(docker, { RunId: 'r4', Image: 'img:1', HealthTimeoutMs: 1000 });
        const prov = new ThrowawayParentFederationProvisioner(idp, targetFile, planFile, 10_000);
        const pending = prov.Provision({} as ResolvedTarget, 'r4', Logger());
        for (let i = 0; i < 100 && !existsSync(targetFile); i++)
        {
            await new Promise((r) => setTimeout(r, 50));
        }
        const published = JSON.parse(readFileSync(targetFile, 'utf8'));
        assert.equal(statSync(targetFile).mode & 0o077, 0, 'target file is owner-only');
        writeFileSync(planFile, JSON.stringify(Plan(published.PublicIssuerBase)));
        const plan = await pending;
        assert.equal(plan.TestTenant, 't');
        await prov.Teardown(Logger());
        assert.ok(docker.Verbs().includes('network rm'));
    });

    it('rejects a plan whose parent is production or not this run\'s parent', () =>
    {
        const parent = { PublicIssuerBase: 'https://localhost:7101' };
        assert.throws(() => ThrowawayParentFederationProvisioner.CheckPlanUsesParent(Plan('https://login.pragmatic-tech.ai'), parent), ParentTargetRefusal);
        assert.throws(() => ThrowawayParentFederationProvisioner.CheckPlanUsesParent(Plan('https://localhost:9999'), parent), ParentTargetRefusal);
        ThrowawayParentFederationProvisioner.CheckPlanUsesParent(Plan('https://localhost:7101'), parent);
    });
});
