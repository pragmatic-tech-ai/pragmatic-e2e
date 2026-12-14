import type { ConnectorCredentialsStatusDto, SetConnectorCredentialsParams } from '../wire/wire-types.js'
import { LoopApiAnswers, type ILoopApi } from './loop-api.js'

/** What the access-control acceptance needs to set a connector credential on an environment and read back its non-secret metadata. */
export interface IConnectorSecretClient
{
    /** Stores the connector's secret in the environment (the tenant owner, Admin-gated); resolves once the environment acknowledged it. */
    Set(env: string, connectorId: string, credentials: string): Promise<void>
    /** The non-secret read-back: whether the connector has a secret stored. The answer never carries the secret. */
    Status(env: string, connectorId: string): Promise<ConnectorCredentialsStatusDto>
}

/**
 * The connector-secret set and metadata read over the tenant API, as the tenant owner:
 * `PUT /tenant-api/environments/:name/admin/connector-credentials` and `GET .../connector-credentials/:connector`.
 * The secret travels only in the request body; no error or answer text this client builds ever includes it.
 */
export class ConnectorSecretClient implements IConnectorSecretClient
{
    private static readonly EnvironmentsPath = '/tenant-api/environments/'
    private static readonly CredentialsSegment = '/admin/connector-credentials'
    private static readonly MethodGet = 'GET'
    private static readonly MethodPut = 'PUT'
    private static readonly OpSet = 'connector credentials set'
    private static readonly OpStatus = 'connector credentials read'
    private static readonly MissingBody = ' answered without a body'
    private static readonly MalformedBody = ' answered with an unexpected body'

    public constructor(private readonly owner: ILoopApi)
    {
    }

    public async Set(env: string, connectorId: string, credentials: string): Promise<void>
    {
        const C = ConnectorSecretClient
        const body: SetConnectorCredentialsParams = { connectorId, credentials }
        LoopApiAnswers.Require(await this.owner.Call(C.MethodPut, this.Path(env), body), C.OpSet)
    }

    public async Status(env: string, connectorId: string): Promise<ConnectorCredentialsStatusDto>
    {
        const C = ConnectorSecretClient
        const answer = LoopApiAnswers.Require(await this.owner.Call(C.MethodGet, this.Path(env) + '/' + encodeURIComponent(connectorId)), C.OpStatus)
        if (answer.body === undefined)
        {
            throw new Error(C.OpStatus + C.MissingBody)
        }
        if (typeof answer.body.connectorId !== 'string' || typeof answer.body.configured !== 'boolean')
        {
            throw new Error(C.OpStatus + C.MalformedBody)
        }
        return { connectorId: answer.body.connectorId, configured: answer.body.configured }
    }

    private Path(env: string): string
    {
        return ConnectorSecretClient.EnvironmentsPath + encodeURIComponent(env) + ConnectorSecretClient.CredentialsSegment
    }
}
