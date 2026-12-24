import { PragmaticClient } from '@pragmatic-tech-ai/pragmatic-protocol';
import { GraphCypherSource } from '@pragmatic-tech-ai/pragmatic-graph-connection';
import { NodeCypherTransportFactory } from '@pragmatic-tech-ai/pragmatic-graph-connection/node';
import { RunLogger } from '../logging/run-logger.js';

/** One compiled package contributed into a graph: the shape of the protocol `ContributedPackageDto`. */
export interface SeedPackage
{
    Id: string;
    Version: string;
    /** The package's compiled model JSON — what env-server composes into the live read graph. */
    ModelJson: string;
}

/**
 * Seeds a graph and reads it back over the environment's live Cypher plane — the SAME data source the Plexus graph
 * viewer reads (the shared graph-connection layer, no Plexus internals, no Electron). The autonomous e2e journey suite seeds through
 * `graph/contribute` and asserts `MATCH (n)` returns the seeded nodes, exactly as the design (2026-12-15 §Journey 1)
 * specifies.
 */
export interface IGraphClient
{
    /** Contributes `packages` into `graphName` for `solutionId` (the publish/seed step), then returns. */
    Contribute(graphName: string, solutionId: string, packages: readonly SeedPackage[], log: RunLogger): Promise<void>;
    /** The number of nodes the graph's live read plane returns (the read-back assertion). */
    NodeCount(graphName: string, log: RunLogger): Promise<number>;
}

/**
 * The real client over a running environment's protocol WebSocket. Seeding uses the protocol client's
 * `ContributeGraph`; the read-back uses the graph-connection `GraphCypherSource` (the viewer's own source) over a
 * node Cypher transport. A fresh connection is opened and disposed per call so a run leaks no socket.
 */
export class PragmaticGraphClient implements IGraphClient
{
    private static readonly ContributedMessage = 'graph contributed';
    private static readonly ReadBackMessage = 'graph read back';
    private static readonly EmptySource = '';

    public constructor(private readonly wsUrl: string, private readonly bearerToken: string)
    {
    }

    public async Contribute(graphName: string, solutionId: string, packages: readonly SeedPackage[], log: RunLogger): Promise<void>
    {
        const client = await PragmaticClient.ConnectAsync(this.wsUrl, { bearerToken: this.bearerToken });
        try
        {
            await client.ContributeGraph({
                graphName,
                solutionId,
                packages: packages.map((p) => ({ id: p.Id, version: p.Version, modelJson: p.ModelJson })),
            });
            log.Info(PragmaticGraphClient.ContributedMessage, { graph: graphName, solutionId, packages: packages.length });
        }
        finally
        {
            await client.DisposeAsync();
        }
    }

    public async NodeCount(graphName: string, log: RunLogger): Promise<number>
    {
        const transport = await NodeCypherTransportFactory.ConnectAsync(this.wsUrl, this.bearerToken);
        try
        {
            const data = await new GraphCypherSource(transport).LoadGraph({ Name: graphName, Source: PragmaticGraphClient.EmptySource });
            log.Info(PragmaticGraphClient.ReadBackMessage, { graph: graphName, nodes: data.Nodes.length, edges: data.Edges.length });
            return data.Nodes.length;
        }
        finally
        {
            await transport.DisposeAsync();
        }
    }
}
