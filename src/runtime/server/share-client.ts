import { readFileSync } from 'node:fs'
import { PragmaticClient, ShareStatus, type ListSharesParams, type ListSharesResultDto, type ShareParams, type ShareResultDto, type ShareSubjectDto, type UnshareParams, type UnshareResultDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import { AppDataDeniedError } from './app-data-client.js'

/**
 * Per-record sharing on a deployed app, as a signed-in account.
 * Note: `env` is currently unused by every method (the runtime ws URL is already per-env); kept for symmetry with `AppDataClient`.
 */
export interface IShareClient
{
    /** Grants `rights` on a record to `subject`. Throws AppDataDeniedError when RBAC refuses. */
    Share(env: string, concept: string, id: string, subject: ShareSubjectDto, rights: string[]): Promise<ShareResultDto>
    /** Revokes `subject`'s grant on a record. Throws AppDataDeniedError when RBAC refuses. */
    Unshare(env: string, concept: string, id: string, subject: ShareSubjectDto): Promise<UnshareResultDto>
    /** Lists the grants on a record. */
    ListShares(env: string, concept: string, id: string): Promise<ListSharesResultDto>
}

/** An open connection to an environment's runtime, authorised as one account. */
export interface IShareConnection
{
    Share(params: ShareParams): Promise<ShareResultDto>
    Unshare(params: UnshareParams): Promise<UnshareResultDto>
    ListShares(params: ListSharesParams): Promise<ListSharesResultDto>
    Close(): Promise<void>
}

/** Opens a sharing connection to the runtime websocket with a bearer token. */
export type ShareConnector = (wsUrl: string, token: string) => Promise<IShareConnection>

/** The `PragmaticClient`-backed connection (production): `ShareRecord` / `UnshareRecord` / `ListRecordShares`. */
export class ProtocolShareConnector
{
    public static async Connect(wsUrl: string, token: string): Promise<IShareConnection>
    {
        const client = await PragmaticClient.ConnectAsync(wsUrl, { bearerToken: token })
        return {
            Share: params => client.ShareRecord(params),
            Unshare: params => client.UnshareRecord(params),
            ListShares: params => client.ListRecordShares(params),
            Close: () => client.DisposeAsync(),
        }
    }
}

/**
 * Per-record sharing over the runtime websocket, as the principal whose bearer token the token source yields
 * (read per call, never logged).
 */
export class ShareClient implements IShareClient
{
    private static readonly DeniedPattern = /denied|forbidden|not authori[sz]ed|unauthori[sz]ed|permission/i
    private static readonly ShareFailed = 'share failed: '
    private static readonly ReasonSep = ': '
    private static readonly NoReason = ''
    private static readonly TokenEncoding = 'utf8'

    public constructor(
        private readonly runtimeWsUrl: string,
        private readonly token: () => string,
        private readonly connect: ShareConnector = ProtocolShareConnector.Connect)
    {
    }

    /** A client whose bearer token is read from `tokenFile` on every call (never held or logged). */
    public static FromTokenFile(runtimeWsUrl: string, tokenFile: string, connect: ShareConnector = ProtocolShareConnector.Connect): ShareClient
    {
        return new ShareClient(runtimeWsUrl, () => readFileSync(tokenFile, ShareClient.TokenEncoding).trim(), connect)
    }

    public Share(_env: string, concept: string, id: string, subject: ShareSubjectDto, rights: string[]): Promise<ShareResultDto>
    {
        return this.Run(connection => connection.Share({ concept, id, subject, rights }), ShareClient.AssertApplied)
    }

    public Unshare(_env: string, concept: string, id: string, subject: ShareSubjectDto): Promise<UnshareResultDto>
    {
        return this.Run(connection => connection.Unshare({ concept, id, subject }), ShareClient.AssertApplied)
    }

    public ListShares(_env: string, concept: string, id: string): Promise<ListSharesResultDto>
    {
        return this.Run(connection => connection.ListShares({ concept, id }))
    }

    private async Run<T>(operation: (connection: IShareConnection) => Promise<T>, verify?: (result: T) => void): Promise<T>
    {
        const connection = await this.connect(this.runtimeWsUrl, this.token())
        try
        {
            const result = await ShareClient.MapDenial(operation(connection))
            // The status check sits outside the message-pattern mapping: a status is already classified.
            verify?.(result)
            return result
        }
        finally
        {
            await ShareClient.CloseQuietly(connection)
        }
    }

    /** Maps a thrown denial-looking error (transport/RBAC refusal) to AppDataDeniedError. */
    private static async MapDenial<T>(pending: Promise<T>): Promise<T>
    {
        try
        {
            return await pending
        }
        catch (error)
        {
            if (error instanceof Error && !(error instanceof AppDataDeniedError) && ShareClient.DeniedPattern.test(error.message))
            {
                throw new AppDataDeniedError(error.message)
            }
            throw error
        }
    }

    private static AssertApplied(result: ShareResultDto | UnshareResultDto): void
    {
        if (result.status === ShareStatus.Applied)
        {
            return
        }
        const message = ShareClient.ShareFailed + result.status + (result.reason === undefined ? ShareClient.NoReason : ShareClient.ReasonSep + result.reason)
        throw result.status === ShareStatus.Denied ? new AppDataDeniedError(message) : new Error(message)
    }

    /** Closes the connection; a close failure is dropped so it can never mask the operation's outcome. */
    private static async CloseQuietly(connection: IShareConnection): Promise<void>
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
