/** The local development kind cluster's fixed coordinates (e2e-owned; mirrors what `dev/dev-cluster.ts up` creates). */
export class LocalDevClusterCoords
{
    private static readonly Name = 'pragmatic-dev'
    private static readonly ContextPrefix = 'kind-'
    private static readonly NodeSuffix = '-control-plane'
    /** The kubectl context: `kind-pragmatic-dev`. */
    public static readonly Context = LocalDevClusterCoords.ContextPrefix + LocalDevClusterCoords.Name
    /** The kind node container: `pragmatic-dev-control-plane`. */
    public static readonly Node = LocalDevClusterCoords.Name + LocalDevClusterCoords.NodeSuffix
}

/**
 * Which local cluster the gated real-cluster smokes run against. They default to the local development kind cluster
 * (LocalDevCluster: context `kind-pragmatic-dev`, node `pragmatic-dev-control-plane`; `dev/dev-cluster.ts up` creates
 * it). Any other kind cluster works the same way. Set PRAGMATIC_SMOKE_CONTEXT to its kubectl context (e.g.
 * `kind-pragmatic-images`) and the node container follows (`<name>-control-plane`); PRAGMATIC_SMOKE_NODE overrides the
 * node when it does not. Docker Desktop's built-in Kubernetes still works: context `docker-desktop`, node
 * `desktop-control-plane`.
 */
export class SmokeCluster
{
    public static readonly ContextEnv = 'PRAGMATIC_SMOKE_CONTEXT'
    public static readonly NodeEnv = 'PRAGMATIC_SMOKE_NODE'
    public static readonly DefaultContext = LocalDevClusterCoords.Context
    public static readonly DefaultNode = LocalDevClusterCoords.Node
    private static readonly KindContextPrefix = 'kind-'
    private static readonly ControlPlaneSuffix = '-control-plane'

    /** The kubectl context the smokes drive. */
    public static Context(env: NodeJS.ProcessEnv = process.env): string
    {
        return SmokeCluster.Setting(env, SmokeCluster.ContextEnv) ?? SmokeCluster.DefaultContext
    }

    /** The kind node container images are loaded into (see KindImageLoader). */
    public static Node(env: NodeJS.ProcessEnv = process.env): string
    {
        const explicit = SmokeCluster.Setting(env, SmokeCluster.NodeEnv)
        if (explicit !== undefined)
        {
            return explicit
        }
        const context = SmokeCluster.Setting(env, SmokeCluster.ContextEnv)
        if (context !== undefined && context.startsWith(SmokeCluster.KindContextPrefix))
        {
            return context.slice(SmokeCluster.KindContextPrefix.length) + SmokeCluster.ControlPlaneSuffix
        }
        return SmokeCluster.DefaultNode
    }

    private static Setting(env: NodeJS.ProcessEnv, name: string): string | undefined
    {
        const value = env[name]
        return value === undefined || value.length === 0 ? undefined : value
    }
}
