import { AppWriteStatus, PragmaticClient, type CypherAppDeployParamsDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import { LoopApiAnswers, type ILoopApi } from './loop-api.js'

/** Deploys a prebuilt app bundle into a runtime environment. */
export interface IDeployClient
{
    Deploy(env: string, params: CypherAppDeployParamsDto): Promise<void>
}

/** An open, deploy-authorised connection to an environment's runtime. */
export interface IDeployConnection
{
    Deploy(params: CypherAppDeployParamsDto): Promise<{ status: string; reason?: string }>
    Close(): Promise<void>
}

/** Opens a deploy connection to the runtime websocket with a bearer token. */
export type DeployConnector = (wsUrl: string, token: string) => Promise<IDeployConnection>

/** The `PragmaticClient`-backed connection (production). */
export class ProtocolDeployConnector
{
    public static readonly Connect: DeployConnector = async (wsUrl, token) =>
    {
        const client = await PragmaticClient.ConnectAsync(wsUrl, { bearerToken: token })
        return { Deploy: p => client.DeployApplication(p), Close: () => client.DisposeAsync() }
    }
}

/**
 * Deploy path (b): drives the same route as the console's deploy credential. As the tenant owner it grants the `deployer`
 * principal Admin and mints a short-lived `application-deploy` token over the existing tenant-API grants/tokens leaves
 * (the same effect as the console's AdminIssueDeployToken), then sends `application/deploy` on the runtime websocket.
 */
export class DeployClient implements IDeployClient
{
    private static readonly EnvironmentsPath = '/tenant-api/environments/'
    private static readonly AdminSegment = '/admin/'
    private static readonly GrantsLeaf = 'grants'
    private static readonly TokensLeaf = 'tokens'
    private static readonly MethodPost = 'POST'
    private static readonly DeployerPrincipal = 'deployer'
    private static readonly DeployerRole = 'Admin'
    private static readonly RealmKind = 'Realm'
    private static readonly DeployScope = 'application-deploy'
    private static readonly DeployTtlSeconds = 900
    private static readonly OpGrant = 'deployer grant'
    private static readonly OpMint = 'deploy token mint'
    private static readonly MissingToken = 'deploy token mint answered without a token'
    private static readonly NoReason = ''
    private static readonly NotApplied = 'deploy was not applied: '
    private static readonly ReasonSep = ': '

    public constructor(
        private readonly owner: ILoopApi,
        private readonly runtimeWsUrl: string,
        private readonly connect: DeployConnector = ProtocolDeployConnector.Connect)
    {
    }

    public async Deploy(env: string, params: CypherAppDeployParamsDto): Promise<void>
    {
        const D = DeployClient
        const token = await this.MintToken(env)
        const connection = await this.connect(this.runtimeWsUrl, token)
        try
        {
            const result = await connection.Deploy(params)
            if (result.status !== AppWriteStatus.Applied)
            {
                throw new Error(D.NotApplied + result.status + (result.reason === undefined ? D.NoReason : D.ReasonSep + result.reason))
            }
        }
        finally
        {
            await DeployClient.CloseQuietly(connection)
        }
    }

    /** Closes the connection; a close failure is dropped so it can never mask the deploy outcome. */
    private static async CloseQuietly(connection: IDeployConnection): Promise<void>
    {
        try
        {
            await connection.Close()
        }
        catch
        {
            // Intentionally ignored: the deploy result (or its error) is what the caller needs.
        }
    }

    private async MintToken(env: string): Promise<string>
    {
        const D = DeployClient
        LoopApiAnswers.Require(await this.owner.Call(D.MethodPost, this.AdminPath(env, D.GrantsLeaf),
            { subject: D.DeployerPrincipal, role: D.DeployerRole, resourceKind: D.RealmKind, resourcePath: [] }), D.OpGrant)
        const answer = LoopApiAnswers.Require(await this.owner.Call(D.MethodPost, this.AdminPath(env, D.TokensLeaf),
            { principalId: D.DeployerPrincipal, scopes: [D.DeployScope], expiresInSeconds: D.DeployTtlSeconds }), D.OpMint)
        const token = answer.body?.token
        if (typeof token !== 'string' || token.length === 0)
        {
            throw new Error(D.MissingToken)
        }
        return token
    }

    private AdminPath(env: string, leaf: string): string
    {
        return DeployClient.EnvironmentsPath + encodeURIComponent(env) + DeployClient.AdminSegment + leaf
    }
}
