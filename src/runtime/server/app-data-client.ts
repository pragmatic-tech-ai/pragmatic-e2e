import { readFileSync } from 'node:fs'
import { AppWriteOpKind, AppWriteStatus, PragmaticClient, type AppWriteOpDto, type AppWriteResultDto } from '@pragmatic-tech-ai/pragmatic-protocol'

/** An RBAC refusal of an app-data read or write (the signed-in account lacks the grant). */
export class AppDataDeniedError extends Error
{
    private static readonly ErrorName = 'AppDataDeniedError'

    public constructor(message: string)
    {
        super(message)
        this.name = AppDataDeniedError.ErrorName
    }
}

/** The rows a read answered. */
export interface AppDataRows
{
    columns: string[]
    rows: unknown[][]
}

/**
 * Reads and writes a deployed app's runtime data as a signed-in account.
 * Note: `env` is currently unused by every method, because the runtime ws URL is already per-env; it is kept for
 * interface symmetry with `DeployClient`.
 */
export interface IAppDataClient
{
    /** Creates an instance of `concept`; resolves to the new instance's id. Throws AppDataDeniedError when RBAC refuses. */
    Create(env: string, concept: string, fields: Record<string, unknown>): Promise<string>
    /** Updates fields of instance `id`. Throws AppDataDeniedError when RBAC refuses. */
    Update(env: string, concept: string, id: string, fields: Record<string, unknown>): Promise<void>
    /** Deletes instance `id`. Throws AppDataDeniedError when RBAC refuses. */
    Delete(env: string, concept: string, id: string): Promise<void>
    /** Runs a Cypher read over the app's data. Throws AppDataDeniedError when RBAC refuses. */
    Read(env: string, cypher: string, modelId?: string): Promise<AppDataRows>
}

/** An open connection to an environment's runtime, authorised as one account. */
export interface IAppDataConnection
{
    Write(operations: AppWriteOpDto[]): Promise<AppWriteResultDto>
    Query(cypher: string, modelId?: string): Promise<AppDataRows>
    Close(): Promise<void>
}

/** Opens an app-data connection to the runtime websocket with a bearer token. */
export type AppDataConnector = (wsUrl: string, token: string) => Promise<IAppDataConnection>

/** The `PragmaticClient`-backed connection (production): `WriteAppData` for writes, `CypherQuery` for reads. */
export class ProtocolAppDataConnector
{
    public static async Connect(wsUrl: string, token: string): Promise<IAppDataConnection>
    {
        const client = await PragmaticClient.ConnectAsync(wsUrl, { bearerToken: token })
        return {
            Write: ops => client.WriteAppData({ operations: ops }),
            Query: async (cypher, modelId) =>
            {
                const page = await client.CypherQuery(cypher, undefined, undefined, modelId)
                return { columns: page.columns, rows: page.items }
            },
            Close: () => client.DisposeAsync(),
        }
    }
}

/**
 * App-data CRUD against a deployed app over the runtime websocket, as the principal whose bearer token the token source
 * yields (read per call, never logged). Use a second instance with another principal's token for the RBAC-denial path.
 */
export class AppDataClient implements IAppDataClient
{
    private static readonly DeniedPattern = /denied|forbidden|not authori[sz]ed|unauthori[sz]ed|permission/i
    private static readonly WriteFailed = 'app data write failed: '
    private static readonly ReasonSep = ': '
    private static readonly NoReason = ''
    private static readonly NoResult = 'app data write answered without a result'
    private static readonly TokenEncoding = 'utf8'
    private static readonly NoId = 'app data create answered without an id'

    public constructor(
        private readonly runtimeWsUrl: string,
        private readonly token: () => string,
        private readonly connect: AppDataConnector = ProtocolAppDataConnector.Connect)
    {
    }

    /** A client whose bearer token is read from `tokenFile` on every call (never held or logged). */
    public static FromTokenFile(runtimeWsUrl: string, tokenFile: string, connect: AppDataConnector = ProtocolAppDataConnector.Connect): AppDataClient
    {
        return new AppDataClient(runtimeWsUrl, () => readFileSync(tokenFile, AppDataClient.TokenEncoding).trim(), connect)
    }

    public async Create(_env: string, concept: string, fields: Record<string, unknown>): Promise<string>
    {
        const id = await this.WriteOne({ op: AppWriteOpKind.Create, concept, fields })
        if (id === undefined)
        {
            throw new Error(AppDataClient.NoId)
        }
        return id
    }

    public async Update(_env: string, concept: string, id: string, fields: Record<string, unknown>): Promise<void>
    {
        await this.WriteOne({ op: AppWriteOpKind.Update, concept, id, fields })
    }

    public async Delete(_env: string, concept: string, id: string): Promise<void>
    {
        await this.WriteOne({ op: AppWriteOpKind.Delete, concept, id })
    }

    public async Read(_env: string, cypher: string, modelId?: string): Promise<AppDataRows>
    {
        const connection = await this.connect(this.runtimeWsUrl, this.token())
        try
        {
            return await connection.Query(cypher, modelId)
        }
        catch (error)
        {
            if (error instanceof Error && !(error instanceof AppDataDeniedError) && AppDataClient.DeniedPattern.test(error.message))
            {
                throw new AppDataDeniedError(error.message)
            }
            throw error
        }
        finally
        {
            await AppDataClient.CloseQuietly(connection)
        }
    }

    private async WriteOne(operation: AppWriteOpDto): Promise<string | undefined>
    {
        const D = AppDataClient
        const connection = await this.connect(this.runtimeWsUrl, this.token())
        try
        {
            const result = (await connection.Write([operation])).results[0]
            if (result === undefined)
            {
                throw new Error(D.NoResult)
            }
            if (result.status !== AppWriteStatus.Applied)
            {
                const message = D.WriteFailed + result.status + (result.reason === undefined ? D.NoReason : D.ReasonSep + result.reason)
                throw result.status === AppWriteStatus.Denied ? new AppDataDeniedError(message) : new Error(message)
            }
            return result.id
        }
        finally
        {
            await D.CloseQuietly(connection)
        }
    }

    /** Closes the connection; a close failure is dropped so it can never mask the operation's outcome. */
    private static async CloseQuietly(connection: IAppDataConnection): Promise<void>
    {
        try
        {
            await connection.Close()
        }
        catch
        {
            // Intentionally ignored: the operation's result (or its error) is what the caller needs.
        }
    }
}
