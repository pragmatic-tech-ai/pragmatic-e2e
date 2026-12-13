import type { SecurityChangesDto, TeamMemberDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import type { CreateAccountParams, EnvType, GrantMutationDto, PromotionResultDto, SecurityCatalogDto, SecurityModelDto, Template } from '../wire/wire-types.js'
import { LoopApiAnswers, type ILoopApi } from './loop-api.js'

/** What a caller needs of a created environment. */
export interface LoopEnvironment
{
    name: string
    environmentId: string
    status: string
}

/** The tenant owner's environment operations (the tenant API). */
export interface ILoopEnvironments
{
    Create(name: string, template: Template, type: EnvType): Promise<LoopEnvironment>
    /** True when the environment existed and was deleted; false when there was none. */
    Delete(name: string): Promise<boolean>
    AdminCreateAccount(name: string, params: CreateAccountParams): Promise<void>
    AdminGrantRole(name: string, mutation: GrantMutationDto): Promise<void>
    AdminGetSecurityModel(name: string): Promise<SecurityModelDto | undefined>
    AdminSetSecurityModel(name: string, securityModel: SecurityModelDto): Promise<void>
    AdminGetSecurityCatalog(name: string): Promise<SecurityCatalogDto>
    /** A team's effective membership (synced and manual). */
    AdminListTeamMembers(name: string, team: string): Promise<TeamMemberDto[]>
    /** The environment's security-change audit trail, oldest first as the server keeps it. */
    AdminListSecurityChanges(name: string): Promise<SecurityChangesDto[]>
}

/** Graph create and promote, both as the owner. */
export interface ILoopGraphs
{
    Create(envName: string, name: string, description: string): Promise<void>
    Promote(sourceEnv: string, graphName: string, targetEnv: string): Promise<PromotionResultDto>
}

/** The tenant owner's environment operations over the tenant API. */
export class TenantApiLoopEnvironments implements ILoopEnvironments
{
    private static readonly EnvironmentsPath = '/tenant-api/environments'
    private static readonly AdminSegment = '/admin/'
    private static readonly AccountsLeaf = 'accounts'
    private static readonly GrantsLeaf = 'grants'
    private static readonly SecurityModelLeaf = 'security-model'
    private static readonly SecurityCatalogLeaf = 'security-catalog'
    private static readonly TeamMembersLeaf = 'team-members/'
    private static readonly SecurityChangesLeaf = 'security-changes'
    private static readonly MethodGet = 'GET'
    private static readonly MethodPost = 'POST'
    private static readonly MethodPut = 'PUT'
    private static readonly MethodDelete = 'DELETE'
    private static readonly StatusNotFound = 404
    private static readonly OpCreate = 'environment create'
    private static readonly OpDelete = 'environment delete'
    private static readonly OpAccount = 'account create'
    private static readonly OpGrant = 'role grant'
    private static readonly OpGetModel = 'security setting read'
    private static readonly OpSetModel = 'security setting write'
    private static readonly OpCatalog = 'security catalog read'
    private static readonly OpTeamMembers = 'team members read'
    private static readonly OpSecurityChanges = 'security changes read'
    private static readonly MissingBody = ' answered without a body'

    public constructor(private readonly owner: ILoopApi)
    {
    }

    public async Create(name: string, template: Template, type: EnvType): Promise<LoopEnvironment>
    {
        const E = TenantApiLoopEnvironments
        const answer = LoopApiAnswers.Require(await this.owner.Call(E.MethodPost, E.EnvironmentsPath, { name, template, type }), E.OpCreate)
        const body = answer.body
        if (body === undefined)
        {
            throw new Error(E.OpCreate + E.MissingBody)
        }
        return { name: String(body.name), environmentId: String(body.environmentId), status: String(body.status) }
    }

    public async Delete(name: string): Promise<boolean>
    {
        const E = TenantApiLoopEnvironments
        const answer = await this.owner.Call(E.MethodDelete, E.EnvironmentsPath + '/' + encodeURIComponent(name))
        if (answer.status === E.StatusNotFound)
        {
            return false
        }
        LoopApiAnswers.Require(answer, E.OpDelete)
        return true
    }

    public async AdminCreateAccount(name: string, params: CreateAccountParams): Promise<void>
    {
        const E = TenantApiLoopEnvironments
        LoopApiAnswers.Require(await this.owner.Call(E.MethodPost, this.AdminPath(name, E.AccountsLeaf), params), E.OpAccount)
    }

    public async AdminGrantRole(name: string, mutation: GrantMutationDto): Promise<void>
    {
        const E = TenantApiLoopEnvironments
        LoopApiAnswers.Require(await this.owner.Call(E.MethodPost, this.AdminPath(name, E.GrantsLeaf), mutation), E.OpGrant)
    }

    public async AdminGetSecurityModel(name: string): Promise<SecurityModelDto | undefined>
    {
        const E = TenantApiLoopEnvironments
        const answer = LoopApiAnswers.Require(await this.owner.Call(E.MethodGet, this.AdminPath(name, E.SecurityModelLeaf)), E.OpGetModel)
        return answer.body as unknown as SecurityModelDto | undefined
    }

    public async AdminSetSecurityModel(name: string, securityModel: SecurityModelDto): Promise<void>
    {
        const E = TenantApiLoopEnvironments
        LoopApiAnswers.Require(await this.owner.Call(E.MethodPut, this.AdminPath(name, E.SecurityModelLeaf), { securityModel }), E.OpSetModel)
    }

    public async AdminGetSecurityCatalog(name: string): Promise<SecurityCatalogDto>
    {
        const E = TenantApiLoopEnvironments
        const answer = LoopApiAnswers.Require(await this.owner.Call(E.MethodGet, this.AdminPath(name, E.SecurityCatalogLeaf)), E.OpCatalog)
        if (answer.body === undefined)
        {
            throw new Error(E.OpCatalog + E.MissingBody)
        }
        return answer.body as unknown as SecurityCatalogDto
    }

    public async AdminListTeamMembers(name: string, team: string): Promise<TeamMemberDto[]>
    {
        const E = TenantApiLoopEnvironments
        const path = this.AdminPath(name, E.TeamMembersLeaf + encodeURIComponent(team))
        const answer = LoopApiAnswers.Require(await this.owner.Call(E.MethodGet, path), E.OpTeamMembers)
        if (answer.body === undefined)
        {
            throw new Error(E.OpTeamMembers + E.MissingBody)
        }
        return answer.body as unknown as TeamMemberDto[]
    }

    public async AdminListSecurityChanges(name: string): Promise<SecurityChangesDto[]>
    {
        const E = TenantApiLoopEnvironments
        const answer = LoopApiAnswers.Require(await this.owner.Call(E.MethodGet, this.AdminPath(name, E.SecurityChangesLeaf)), E.OpSecurityChanges)
        if (answer.body === undefined)
        {
            throw new Error(E.OpSecurityChanges + E.MissingBody)
        }
        return answer.body as unknown as SecurityChangesDto[]
    }

    private AdminPath(name: string, leaf: string): string
    {
        return TenantApiLoopEnvironments.EnvironmentsPath + '/' + encodeURIComponent(name) + TenantApiLoopEnvironments.AdminSegment + leaf
    }
}

/** The owner creates the dev graph and promotes it, both over the hive's tenant API. */
export class StackLoopGraphs implements ILoopGraphs
{
    private static readonly TenantEnvironmentsPath = '/tenant-api/environments'
    private static readonly GraphsSegment = '/graphs'
    private static readonly PromoteSegment = '/promote'
    private static readonly MethodPost = 'POST'
    private static readonly OpGraphCreate = 'graph create'
    private static readonly OpPromote = 'promote'
    private static readonly MissingBody = ' answered without a body'

    public constructor(private readonly owner: ILoopApi)
    {
    }

    public async Create(envName: string, name: string, description: string): Promise<void>
    {
        const G = StackLoopGraphs
        const path = G.TenantEnvironmentsPath + '/' + encodeURIComponent(envName) + G.GraphsSegment
        LoopApiAnswers.Require(await this.owner.Call(G.MethodPost, path, { name, description }), G.OpGraphCreate)
    }

    public async Promote(sourceEnv: string, graphName: string, targetEnv: string): Promise<PromotionResultDto>
    {
        const G = StackLoopGraphs
        const path = G.TenantEnvironmentsPath + '/' + encodeURIComponent(sourceEnv) + G.GraphsSegment + '/' + encodeURIComponent(graphName) + G.PromoteSegment
        const answer = LoopApiAnswers.Require(await this.owner.Call(G.MethodPost, path, { targetEnv }), G.OpPromote)
        if (answer.body === undefined)
        {
            throw new Error(G.OpPromote + G.MissingBody)
        }
        return answer.body as unknown as PromotionResultDto
    }
}
