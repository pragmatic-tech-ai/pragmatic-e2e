import type { IJourneyPage } from './journey-page.js'

interface IAdminSnapshot
{
    accounts: Array<{ principalId: string, email: string, disabled: boolean }>
    grants: Array<{ subject: string, role: string, resourceKind: string, resourcePath: string[] }>
}

/**
 * Drives the tenant console's tenant-api (the admin snapshot, accounts and grants routes) as the signed-in owner's browser
 * session. The hosted console's account UI is an icon-only rail the text driver cannot reach, so the staff account is
 * created, granted and disabled through the same-origin HTTP routes instead; the owner holds the tenant `admin` role.
 */
export class TenantConsoleApi
{
    /** The server's grant-role identifier for the tenant Admin role. */
    public static readonly AdminRole = 'Admin'
    private static readonly EnvironmentsRoot = '/tenant-api/environments/'
    private static readonly EnvironmentsCollection = '/tenant-api/environments'
    private static readonly DevelopmentTemplate = 'dev-blank'
    private static readonly DevelopmentType = 'development'
    private static readonly RunningStatus = 'running'
    private static readonly SnapshotLeaf = '/admin/snapshot'
    private static readonly AccountsLeaf = '/admin/accounts'
    private static readonly GraphsLeaf = '/graphs'
    private static readonly GrantsLeaf = '/admin/grants'
    private static readonly NameKey = 'name'
    private static readonly Slash = '/'
    private static readonly Get = 'GET'
    private static readonly Post = 'POST'
    private static readonly Delete = 'DELETE'

    public async AccountExists(page: IJourneyPage, environment: string, email: string): Promise<boolean>
    {
        const snapshot = await this.Snapshot(page, environment)
        return snapshot.accounts.some(account => account.email === email)
    }

    public async CreateAccount(page: IJourneyPage, environment: string, email: string, principalId: string, password: string): Promise<void>
    {
        const L = TenantConsoleApi
        await page.RequestJson(L.Post, this.Route(environment) + L.AccountsLeaf, { email, principalId, password })
    }

    public async HasGrant(page: IJourneyPage, environment: string, principalId: string, role: string): Promise<boolean>
    {
        const snapshot = await this.Snapshot(page, environment)
        return snapshot.grants.some(grant => grant.subject === principalId && grant.role === role)
    }

    public async GrantRole(page: IJourneyPage, environment: string, principalId: string, role: string): Promise<void>
    {
        const L = TenantConsoleApi
        await page.RequestJson(L.Post, this.Route(environment) + L.GrantsLeaf, { subject: principalId, role })
    }

    /** Disables the account; false when it was already disabled (or is not listed), true when this call disabled it. */
    public async DisableAccount(page: IJourneyPage, environment: string, principalId: string): Promise<boolean>
    {
        const L = TenantConsoleApi
        const snapshot = await this.Snapshot(page, environment)
        if (snapshot.accounts.some(account => account.principalId === principalId && account.disabled))
        {
            return false
        }
        await page.RequestJson(L.Delete, this.Route(environment) + L.AccountsLeaf + L.Slash + encodeURIComponent(principalId))
        return true
    }

    /** Creates the environment as a Development one (the type the desktop relay's contribute action requires). */
    public async CreateEnvironment(page: IJourneyPage, name: string): Promise<void>
    {
        const L = TenantConsoleApi
        await page.RequestJson(L.Post, L.EnvironmentsCollection, { name, template: L.DevelopmentTemplate, type: L.DevelopmentType })
    }

    /** Whether the environment is listed with the ready status `running`. */
    public async EnvironmentRunning(page: IJourneyPage, name: string): Promise<boolean>
    {
        const environments = await this.ListEnvironments(page)
        return environments.some(environment => environment.name === name && environment.status === TenantConsoleApi.RunningStatus)
    }

    /** Whether the environment is listed, in any status. */
    public async EnvironmentExists(page: IJourneyPage, name: string): Promise<boolean>
    {
        const environments = await this.ListEnvironments(page)
        return environments.some(environment => environment.name === name)
    }

    /** The graphs the environment lists as deployed (an array, or an object holding `graphs`); empty when none. */
    public async ListGraphs(page: IJourneyPage, environment: string): Promise<unknown[]>
    {
        const L = TenantConsoleApi
        const answer = await page.RequestJson(L.Get, this.Route(environment) + L.GraphsLeaf) as unknown
        if (Array.isArray(answer))
        {
            return answer
        }
        const graphs = (answer as { graphs?: unknown } | null)?.graphs
        return Array.isArray(graphs) ? graphs : []
    }

    /** Creates the graph in the environment (a Development one); Plexus later contributes packages into it. */
    public async CreateGraph(page: IJourneyPage, environment: string, graphName: string): Promise<void>
    {
        const L = TenantConsoleApi
        await page.RequestJson(L.Post, this.Route(environment) + L.GraphsLeaf, { [L.NameKey]: graphName })
    }

    /** The listed graph's package count; 0 when it is not listed or reports no numeric count. */
    public async GraphPackageCount(page: IJourneyPage, environment: string, graphName: string): Promise<number>
    {
        const entry = await this.FindGraph(page, environment, graphName)
        const count = (entry as { packageCount?: unknown } | undefined)?.packageCount
        return typeof count === 'number' ? count : 0
    }

    /** Whether a graph of that name is listed in the environment. */
    public async GraphExists(page: IJourneyPage, environment: string, graphName: string): Promise<boolean>
    {
        return await this.FindGraph(page, environment, graphName) !== undefined
    }

    private async FindGraph(page: IJourneyPage, environment: string, graphName: string): Promise<unknown>
    {
        const graphs = await this.ListGraphs(page, environment)
        return graphs.find(entry => entry !== null && typeof entry === 'object' && (entry as { name?: unknown }).name === graphName)
    }

    private async ListEnvironments(page: IJourneyPage): Promise<Array<{ name?: unknown, status?: unknown }>>
    {
        const L = TenantConsoleApi
        const answer = await page.RequestJson(L.Get, L.EnvironmentsCollection) as unknown
        return Array.isArray(answer) ? answer.filter(entry => entry !== null && typeof entry === 'object') : []
    }

    private Route(environment: string): string
    {
        return TenantConsoleApi.EnvironmentsRoot + encodeURIComponent(environment)
    }

    private async Snapshot(page: IJourneyPage, environment: string): Promise<IAdminSnapshot>
    {
        const L = TenantConsoleApi
        const snapshot = await page.RequestJson(L.Get, this.Route(environment) + L.SnapshotLeaf) as Partial<IAdminSnapshot> | null
        return { accounts: snapshot?.accounts ?? [], grants: snapshot?.grants ?? [] }
    }
}
