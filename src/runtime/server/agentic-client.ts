import type { ActionApprovalDto, ActionOutcome } from '../wire/wire-types.js'
import { OperatorApiClient, type FetchFunction } from './operator-api-client.js'

/** One catalogued action: the route (method + pattern) a console runs under that action id. */
interface CatalogueAction
{
    method: string
    pattern: string
}

/**
 * The agentic-interface client: drives the same action surface a `pragmatic-act` agent does. A console publishes its
 * action catalogue at `/api/automation/actions` (action id to route); invoking an action sends that route under a realm
 * service bearer. A Supervised action answers 202 with an approval (outcome `queued`); once the owner approves it the same
 * call is re-sent with the approval id on `Pragmatic-Approval` and executes (outcome `executed`). The bearer is only ever
 * sent as the Authorization header: never logged or put in an error.
 */
export class AgenticClient
{
    private static readonly CataloguePath = '/api/automation/actions'
    private static readonly MethodGet = 'GET'
    private static readonly AuthorizationHeader = 'Authorization'
    private static readonly BearerPrefix = 'Bearer '
    private static readonly ContentTypeHeader = 'Content-Type'
    private static readonly JsonType = 'application/json'
    private static readonly ApprovalHeader = 'Pragmatic-Approval'
    private static readonly ActionsField = 'actions'
    private static readonly ActionField = 'action'
    private static readonly MethodField = 'method'
    private static readonly PatternField = 'pattern'
    private static readonly ApprovalField = 'approval'
    private static readonly ErrorField = 'error'
    private static readonly ParamPrefix = ':'
    private static readonly PathSeparator = '/'
    private static readonly StatusAccepted = 202
    private static readonly StatusOkFloor = 200
    private static readonly StatusOkCeiling = 300
    private static readonly OutcomeQueued = 'queued'
    private static readonly OutcomeExecuted = 'executed'
    private static readonly UnknownConsoleMessage = 'unknown console: '
    private static readonly UnknownActionMessage = 'unknown action: '
    private static readonly MissingParamMessage = 'missing path param: '
    private static readonly CatalogueFailedMessage = 'automation catalogue failed: status '
    private static readonly MalformedQueuedMessage = 'queued answer without an approval: '
    private static readonly FailedMessage = ' failed: status '
    private static readonly DetailSeparator = ': '

    private readonly catalogues = new Map<string, Promise<Map<string, CatalogueAction>>>()

    /** `baseUrls` maps a console name (e.g. platform, tenant) to its base URL; `bearer` is the agent's service token. */
    public constructor(
        private readonly baseUrls: Readonly<Record<string, string>>,
        private readonly bearer: string,
        private readonly fetchFn: FetchFunction = (url, init) => fetch(url, init),
    )
    {
    }

    public async Invoke(console: string, action: string, params?: unknown, body?: unknown, approvalId?: string): Promise<ActionOutcome>
    {
        const A = AgenticClient
        const base = this.baseUrls[console]
        if (base === undefined)
        {
            throw new Error(A.UnknownConsoleMessage + console)
        }
        const entry = (await this.Catalogue(console, base)).get(action)
        if (entry === undefined)
        {
            throw new Error(A.UnknownActionMessage + action)
        }
        const path = A.Fill(entry.pattern, params as Record<string, unknown> | undefined)
        const headers: Record<string, string> = { [A.AuthorizationHeader]: A.BearerPrefix + this.bearer }
        if (body !== undefined)
        {
            headers[A.ContentTypeHeader] = A.JsonType
        }
        if (approvalId !== undefined)
        {
            headers[A.ApprovalHeader] = approvalId
        }
        const response = await this.fetchFn(base + path, { method: entry.method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
        const parsed = OperatorApiClient.ParseObject(await response.text())
        if (response.status === A.StatusAccepted)
        {
            const approval = parsed?.[A.ApprovalField]
            if (typeof approval !== 'object' || approval === null)
            {
                throw new Error(A.MalformedQueuedMessage + action)
            }
            return { status: A.OutcomeQueued, approval: approval as ActionApprovalDto }
        }
        if (response.status >= A.StatusOkFloor && response.status < A.StatusOkCeiling)
        {
            return { status: A.OutcomeExecuted, result: parsed }
        }
        throw new Error(action + A.FailedMessage + String(response.status) + A.ErrorDetail(parsed))
    }

    /** The console's catalogue (action id to route), fetched once per console. */
    private Catalogue(console: string, base: string): Promise<Map<string, CatalogueAction>>
    {
        let loaded = this.catalogues.get(console)
        if (loaded === undefined)
        {
            loaded = this.LoadCatalogue(base)
            this.catalogues.set(console, loaded)
            loaded.catch(() => this.catalogues.delete(console))
        }
        return loaded
    }

    private async LoadCatalogue(base: string): Promise<Map<string, CatalogueAction>>
    {
        const A = AgenticClient
        const response = await this.fetchFn(base + A.CataloguePath, { method: A.MethodGet, headers: { [A.AuthorizationHeader]: A.BearerPrefix + this.bearer } })
        const parsed = OperatorApiClient.ParseObject(await response.text())
        if (response.status < A.StatusOkFloor || response.status >= A.StatusOkCeiling)
        {
            throw new Error(A.CatalogueFailedMessage + String(response.status))
        }
        const entries = (parsed?.[A.ActionsField] ?? []) as Record<string, unknown>[]
        const valid = entries.filter(e => typeof e[A.ActionField] === 'string' && typeof e[A.MethodField] === 'string' && typeof e[A.PatternField] === 'string')
        return new Map(valid.map(e => [e[A.ActionField] as string, { method: e[A.MethodField] as string, pattern: e[A.PatternField] as string }]))
    }

    /** Substitutes each `:name` path segment from `params`. */
    private static Fill(pattern: string, params: Record<string, unknown> | undefined): string
    {
        const A = AgenticClient
        return pattern.split(A.PathSeparator).map(segment =>
        {
            if (!segment.startsWith(A.ParamPrefix))
            {
                return segment
            }
            const value = params?.[segment.slice(A.ParamPrefix.length)]
            if (value === undefined)
            {
                throw new Error(A.MissingParamMessage + segment.slice(A.ParamPrefix.length))
            }
            return encodeURIComponent(String(value))
        }).join(A.PathSeparator)
    }

    private static ErrorDetail(parsed: Record<string, unknown> | undefined): string
    {
        const error = parsed?.[AgenticClient.ErrorField]
        return typeof error === 'string' ? AgenticClient.DetailSeparator + error : ''
    }
}
