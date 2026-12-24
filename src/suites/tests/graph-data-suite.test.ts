import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { GraphDataSuite } from '../graph-data-suite.js';
import { RunLogger } from '../../logging/run-logger.js';
import { ResolvedTarget } from '../../targets/resolved-target.js';
import { TargetProfile } from '../../targets/target-profile.js';
import { Credentials, LoginDriver, LoginResult, RealmEndpoint } from '../../identity/oidc-login-client.js';
import { IGraphClient, SeedPackage } from '../../graph/graph-client.js';
import { IJourneyProvisioner, JourneyPlan, JourneyProvisionError } from '../../environment/journey-provisioner.js';

const runId = 'run-j1';

const profile: TargetProfile = {
    name: 'autonomous-e2e-journey',
    tenant: 'journey-1-e2e',
    environment: 'dev',
    graphWs: 'wss://journey-1-e2e.hives.test/ws',
    consoleApi: 'https://journey-1-e2e.hives.test/api',
    secrets: {},
};

function target(): ResolvedTarget
{
    return new ResolvedTarget(profile, {});
}

function plan(): JourneyPlan
{
    return {
        Tenant: 'journey-1-e2e',
        Environment: 'journey1-run-j1',
        GraphName: 'journey-graph',
        SolutionId: 'journey-solution-run-j1',
        GraphWsUrl: 'wss://journey-1-e2e.hives.test/ws?environment=journey1-run-j1',
        TenantRealm: { IssuerBase: 'https://idp.test', Realm: 'journey-1-e2e' },
        LoginClient: { ClientId: 'console', ClientSecret: 's', RedirectUri: 'https://console.test/cb' },
        Owner: { Email: 'owner@journey-1-e2e.test', Password: 'pw' },
    };
}

const seed: readonly SeedPackage[] = [{ Id: 'pkg', Version: '1.0.0', ModelJson: '{"nodes":[],"edges":[]}' }];

class FakeProvisioner implements IJourneyProvisioner
{
    public provisioned = 0;
    public toreDown = 0;
    public lastTarget: ResolvedTarget | undefined;

    public constructor(private readonly result: JourneyPlan)
    {
    }

    public async Provision(t: ResolvedTarget): Promise<JourneyPlan>
    {
        this.provisioned++;
        this.lastTarget = t;
        return this.result;
    }

    public async Teardown(): Promise<void>
    {
        this.toreDown++;
    }
}

class FakeLogin implements LoginDriver
{
    public localCalls = 0;
    public lastCredentials: Credentials | undefined;

    public constructor(private readonly token: string)
    {
    }

    public async LoginFederated(_realm: RealmEndpoint, _client: unknown, credentials: Credentials): Promise<LoginResult>
    {
        return this.Result(credentials);
    }

    public async LoginLocal(_realm: RealmEndpoint, _client: unknown, credentials: Credentials): Promise<LoginResult>
    {
        this.localCalls++;
        this.lastCredentials = credentials;
        return this.Result(credentials);
    }

    private Result(credentials: Credentials): LoginResult
    {
        this.lastCredentials = credentials;
        return { IdToken: '', AccessToken: this.token, Claims: { sub: `user:${credentials.Email}`, roles: [], appRoles: {}, groups: [], raw: {} } };
    }
}

class FakeGraphClient implements IGraphClient
{
    public contributed: { graph: string; solution: string; packages: readonly SeedPackage[] } | undefined;
    public wsUrl = '';
    public token = '';

    public constructor(private readonly nodeCount: number)
    {
    }

    public async Contribute(graphName: string, solutionId: string, packages: readonly SeedPackage[]): Promise<void>
    {
        this.contributed = { graph: graphName, solution: solutionId, packages };
    }

    public async NodeCount(): Promise<number>
    {
        return this.nodeCount;
    }
}

function logger(): RunLogger
{
    return new RunLogger(join(mkdtempSync(join(tmpdir(), 'j1-')), 'run.log'));
}

describe('GraphDataSuite', () =>
{
    it('seeds with the owner token then reads the graph back', async () =>
    {
        const provisioner = new FakeProvisioner(plan());
        const login = new FakeLogin('owner-token');
        const graphClient = new FakeGraphClient(3);
        const suite = new GraphDataSuite(target(), runId, provisioner, login, () => graphClient, seed);

        const log = logger();
        await suite.Setup(log);

        assert.equal(provisioner.provisioned, 1);
        assert.equal(login.localCalls, 1, 'owner signs in locally (break-glass)');
        assert.equal(login.lastCredentials?.Email, 'owner@journey-1-e2e.test');
        assert.equal(graphClient.contributed?.graph, 'journey-graph');
        assert.equal(graphClient.contributed?.solution, 'journey-solution-run-j1');
        assert.deepEqual(graphClient.contributed?.packages, seed);

        const tests = suite.Tests();
        assert.equal(tests.length, 1);
        assert.equal(tests[0].Name, 'graph-data-reads-back');
        await tests[0].Run(log);

        await suite.Teardown(log);
        assert.equal(provisioner.toreDown, 1);
    });

    it('fails the test when the seeded graph reads back empty', async () =>
    {
        const suite = new GraphDataSuite(target(), runId, new FakeProvisioner(plan()), new FakeLogin('t'), () => new FakeGraphClient(0), seed);
        const log = logger();
        await suite.Setup(log);
        await assert.rejects(suite.Tests()[0].Run(log), /read back 0 nodes/);
    });

    it('tears down even though Setup failed mid-provision', async () =>
    {
        const provisioner = new FakeProvisioner(plan());
        const suite = new GraphDataSuite(target(), runId, provisioner, new FakeLogin('t'), () => new FakeGraphClient(1), seed);
        // Tests() before Setup must refuse rather than read an unset plan.
        await assert.rejects(suite.Tests()[0].Run(logger()), /Setup did not complete/);
    });

    it('surfaces a provisioner refusal from Setup (fail-closed)', async () =>
    {
        const refusing: IJourneyProvisioner = {
            Provision: () => Promise.reject(new JourneyProvisionError('not configured')),
            Teardown: () => Promise.resolve(),
        };
        const suite = new GraphDataSuite(target(), runId, refusing, new FakeLogin('t'), () => new FakeGraphClient(1), seed);
        await assert.rejects(suite.Setup(logger()), /not configured/);
    });
});
