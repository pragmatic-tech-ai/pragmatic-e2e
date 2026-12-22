import { ActInvoker } from '../federation/act-invoker.js';
import { RunLogger } from '../logging/run-logger.js';

/** A graph created on a reconciled environment: the non-secret facts the journey asserts and tears down by. */
export interface GraphDescriptor
{
    /** The graph name, as created on the environment. */
    Name: string;
    /** The graph's description, echoed from the created record. */
    Description: string;
}

/**
 * Creates and deletes a graph on a reconciled environment through the governed `platform.graphs.create` /
 * `platform.graphs.delete` actions (area `graphs`), for the author-in-TODL / view-in-Plexus journey: the empty
 * graph Plexus publishes the authored TODL into and the viewer then reads. Both are Autonomous, folded by the
 * environment's tags — Autonomous on a temporary/teardown environment, Supervised on production. The environment
 * must already be reconciled (the create-environment intent applied) before a graph can be created on it.
 */
export class GraphProvisioner
{
    private static readonly Area = 'graphs';
    private static readonly CreateVerb = 'create';
    private static readonly DeleteVerb = 'delete';
    private static readonly EnvParam = 'env';
    private static readonly GraphParam = 'graph';
    private static readonly NameField = 'name';
    private static readonly DescriptionField = 'description';
    private static readonly CreatedMessage = 'graph created';
    private static readonly DeletedMessage = 'graph deleted';
    private static readonly MissingNameMessage = 'platform.graphs.create returned no graph name';

    public constructor(private readonly invoker: ActInvoker)
    {
    }

    /** Creates an empty graph `name` on the reconciled environment `envName`. */
    public async Create(envName: string, name: string, description: string, log: RunLogger): Promise<GraphDescriptor>
    {
        const C = GraphProvisioner;
        const executed = await this.invoker.Invoke(C.Area, C.CreateVerb, { [C.EnvParam]: envName }, { [C.NameField]: name, [C.DescriptionField]: description });
        const descriptor = C.DescriptorOf(executed.Body, description);
        if (descriptor === undefined)
        {
            throw new Error(C.MissingNameMessage);
        }
        log.Info(C.CreatedMessage, { environment: envName, graph: descriptor.Name });
        return descriptor;
    }

    /** Deletes the graph `name` from the environment `envName`. Best-effort teardown: the caller logs a failure. */
    public async Delete(envName: string, name: string, log: RunLogger): Promise<void>
    {
        const C = GraphProvisioner;
        await this.invoker.Invoke(C.Area, C.DeleteVerb, { [C.EnvParam]: envName, [C.GraphParam]: name }, undefined);
        log.Info(C.DeletedMessage, { environment: envName, graph: name });
    }

    /** Reads the create action's response body into a descriptor, or undefined when the graph name is absent. */
    private static DescriptorOf(body: unknown, requestedDescription: string): GraphDescriptor | undefined
    {
        const C = GraphProvisioner;
        if (typeof body !== 'object' || body === null)
        {
            return undefined;
        }
        const record = body as Record<string, unknown>;
        const name = record[C.NameField];
        if (typeof name !== 'string' || name === '')
        {
            return undefined;
        }
        const description = record[C.DescriptionField];
        return { Name: name, Description: typeof description === 'string' ? description : requestedDescription };
    }
}
