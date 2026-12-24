import { TestCase, TestSuite } from '../runner/test-case.js';
import { RunLogger } from '../logging/run-logger.js';
import { RunContext } from '../runs/run-context.js';
import { ResolvedTarget } from '../targets/resolved-target.js';
import { LoginDriver, OidcLoginClient } from '../identity/oidc-login-client.js';
import { IGraphClient, PragmaticGraphClient, SeedPackage } from '../graph/graph-client.js';
import { ActJourneyProvisioner, IJourneyProvisioner, JourneyPlan } from '../environment/journey-provisioner.js';
import { JourneySeed } from '../graph/journey-seed.js';

/** Builds the graph client that seeds + reads a graph over an environment's protocol WebSocket. */
export type GraphClientFactory = (wsUrl: string, bearerToken: string) => IGraphClient;

/**
 * Journey 1 — "view graph data in Plexus", driven HEADLESS at the shared graph-connection layer (design
 * 2026-12-15). Setup provisions a disposable environment + graph, signs in as the tenant's local owner, and
 * contributes a seed package (the publish step); the test reads the graph back over the same Cypher plane the
 * Plexus viewer uses and asserts the seeded nodes are there; Teardown deletes the tenant (cascading env + graph +
 * hive). No Plexus internals, no Electron.
 */
export class GraphDataSuite implements TestSuite
{
    public static readonly SuiteName = 'autonomous-e2e-journey';
    private static readonly TestTimeout = 180_000;

    public readonly Name = GraphDataSuite.SuiteName;
    public readonly RequiresTarget = true;
    public readonly TestTimeoutMs = GraphDataSuite.TestTimeout;

    private plan: JourneyPlan | undefined;
    private client: IGraphClient | undefined;

    public constructor(
        private readonly target: ResolvedTarget,
        private readonly runId: string,
        private readonly provisioner: IJourneyProvisioner,
        private readonly login: LoginDriver,
        private readonly graphClient: GraphClientFactory,
        private readonly seedPackages: readonly SeedPackage[],
    )
    {
    }

    /** Builds the suite from the environment: the governed-action provisioner, the real login client, and the seed fixture. */
    public static Create(context: RunContext): GraphDataSuite
    {
        if (context.Target === null)
        {
            throw new Error(`suite '${GraphDataSuite.SuiteName}' requires a target`);
        }
        return new GraphDataSuite(
            context.Target,
            context.RunId,
            ActJourneyProvisioner.FromEnv(),
            new OidcLoginClient(),
            (wsUrl, bearerToken) => new PragmaticGraphClient(wsUrl, bearerToken),
            JourneySeed.FromEnv(),
        );
    }

    public async Setup(log: RunLogger): Promise<void>
    {
        const plan = await this.provisioner.Provision(this.target, this.runId, log);
        this.plan = plan;
        const owner = await this.login.LoginLocal(plan.TenantRealm, plan.LoginClient, plan.Owner, { LocalMarker: true });
        const client = this.graphClient(plan.GraphWsUrl, owner.AccessToken);
        this.client = client;
        await client.Contribute(plan.GraphName, plan.SolutionId, this.seedPackages, log);
        log.Info('journey seeded', { environment: plan.Environment, graph: plan.GraphName, packages: this.seedPackages.length });
    }

    public Tests(): TestCase[]
    {
        return [{ Name: 'graph-data-reads-back', Run: (log) => this.AssertGraphReadsBack(log) }];
    }

    public async Teardown(log: RunLogger): Promise<void>
    {
        await this.provisioner.Teardown(log);
    }

    /** The published graph reads back over the live Cypher plane with at least one node (the viewer would render it). */
    private async AssertGraphReadsBack(log: RunLogger): Promise<void>
    {
        const plan = this.Plan();
        const nodes = await this.Client().NodeCount(plan.GraphName, log);
        if (nodes <= 0)
        {
            throw new Error(`graph '${plan.GraphName}' read back ${nodes} nodes; expected the seeded data to materialise (>0)`);
        }
        log.Info('autonomous e2e journey passed: published graph data is readable', { graph: plan.GraphName, nodes });
    }

    private Plan(): JourneyPlan
    {
        if (this.plan === undefined)
        {
            throw new Error('journey plan is unset; suite Setup did not complete');
        }
        return this.plan;
    }

    private Client(): IGraphClient
    {
        if (this.client === undefined)
        {
            throw new Error('graph client is unset; suite Setup did not complete');
        }
        return this.client;
    }
}
