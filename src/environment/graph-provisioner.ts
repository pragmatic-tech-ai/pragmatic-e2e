import { ActInvoker } from '../federation/act-invoker.js';
import { RunLogger } from '../logging/run-logger.js';

/** A graph created on a reconciled environment: the non-secret facts of the queued create-graph intent. */
export interface GraphDescriptor
{
    /** The graph name, as created on the environment. */
    Name: string;
    /** The environment the graph was created on, echoed from the created record. */
    Environment: string;
    /** The id of the signed create-graph intent the hive pulls and applies. */
    IntentId: string;
}

/**
 * Creates and deletes a graph on a reconciled environment through the governed `platform.graphs.create` /
 * `platform.graphs.delete` actions (area `graphs`), for the author-in-TODL / view-in-Plexus journey: the empty
 * graph Plexus publishes the authored TODL into and the viewer then reads.
 *
 * Create is TENANT-keyed: `platform.graphs.create` is `POST /api/tenants/:id/graphs` (body `{environment, name,
 * description?}`), because a graph on a hosted hive is created by the hive's own console via a create-graph intent —
 * the platform plane is never the environment's Owner. It returns `{tenantId, hiveId, environment, graph, intentId}`;
 * the graph exists once the hive applies the intent. The ceiling is Autonomous, folded by the tenant's tags
 * (Autonomous on a temporary/teardown tenant, Supervised on production). The environment must already be reconciled
 * (the create-environment intent applied) before a graph can be created on it.
 */
export class GraphProvisioner
{
    private static readonly Area = 'graphs';
    private static readonly CreateVerb = 'create';
    private static readonly DeleteVerb = 'delete';
    private static readonly IdParam = 'id';
    private static readonly EnvParam = 'env';
    private static readonly GraphParam = 'graph';
    private static readonly EnvironmentField = 'environment';
    private static readonly NameField = 'name';
    private static readonly DescriptionField = 'description';
    private static readonly GraphResponseField = 'graph';
    private static readonly IntentIdField = 'intentId';
    private static readonly CreatedMessage = 'graph create-intent issued';
    private static readonly DeletedMessage = 'graph deleted';
    private static readonly MissingFieldsMessage = 'platform.graphs.create returned no graph/environment/intentId';

    public constructor(private readonly invoker: ActInvoker)
    {
    }

    /** Issues a create-graph intent for the empty graph `name` on `tenantId`'s reconciled environment `envName`. */
    public async Create(tenantId: string, envName: string, name: string, description: string, log: RunLogger): Promise<GraphDescriptor>
    {
        const C = GraphProvisioner;
        const executed = await this.invoker.Invoke(
            C.Area,
            C.CreateVerb,
            { [C.IdParam]: tenantId },
            { [C.EnvironmentField]: envName, [C.NameField]: name, [C.DescriptionField]: description },
        );
        const descriptor = C.DescriptorOf(executed.Body);
        if (descriptor === undefined)
        {
            throw new Error(C.MissingFieldsMessage);
        }
        log.Info(C.CreatedMessage, { tenant: tenantId, environment: descriptor.Environment, graph: descriptor.Name, intentId: descriptor.IntentId });
        return descriptor;
    }

    /**
     * Deletes the graph `name` from the environment `envName`. Best-effort teardown: the caller logs a failure. Note
     * this is the environment-keyed `platform.graphs.delete` on the platform plane's own graph store; on a hosted hive
     * the whole tenant is torn down by `platform.tenant.delete` (cascade), so a journey relies on that, not this.
     */
    public async Delete(envName: string, name: string, log: RunLogger): Promise<void>
    {
        const C = GraphProvisioner;
        await this.invoker.Invoke(C.Area, C.DeleteVerb, { [C.EnvParam]: envName, [C.GraphParam]: name }, undefined);
        log.Info(C.DeletedMessage, { environment: envName, graph: name });
    }

    /** Reads the create action's response body into a descriptor, or undefined when a required field is absent. */
    private static DescriptorOf(body: unknown): GraphDescriptor | undefined
    {
        const C = GraphProvisioner;
        if (typeof body !== 'object' || body === null)
        {
            return undefined;
        }
        const record = body as Record<string, unknown>;
        const graph = record[C.GraphResponseField];
        const environment = record[C.EnvironmentField];
        const intentId = record[C.IntentIdField];
        if (typeof graph !== 'string' || graph === '' || typeof environment !== 'string' || typeof intentId !== 'string')
        {
            return undefined;
        }
        return { Name: graph, Environment: environment, IntentId: intentId };
    }
}
