/**
 * The e2e harness's OWN wire DTOs and enums for the server runtime (the backend's HTTP/WS APIs). Plain declarations
 * mirroring the wire JSON, property casing exactly as serialized; independent of every @pragmatic-tech-ai package so
 * the harness is not pinned to a package generation. Transcribed from the console source (pragmatic-tenant-admin
 * tenant-plane environment-dto / environment-record / environment-service-contract) and pragmatic-protocol wire-dtos.
 */

export enum EnvStatus
{
    Running = 'running',
    Stopped = 'stopped',
    Failed = 'failed',
    Unknown = 'unknown'
}

export enum EnvType
{
    Development = 'development',
    Runtime = 'runtime'
}

export enum Template
{
    DevBlank = 'dev-blank',
    DemoContoso = 'demo-contoso',
    RuntimePostgres = 'runtime-postgres'
}

/** Which cloud/cluster backend a hive runs on (mirrors the platform record's wire values). */
export enum HiveBackend
{
    Aks = 'aks',
    Eks = 'eks',
    Gke = 'gke',
    Private = 'private',
    Local = 'local'
}

/** Whether infrastructure is provisioned by the platform or attached from outside. */
export enum InfraMode
{
    Provision = 'provision',
    Attach = 'attach'
}

/** An environment as the console serves it: connect info, no internals or secrets. */
export interface EnvironmentDto
{
    name: string
    template: Template
    type: EnvType
    environmentId: string
    hiveId?: string
    tenantId?: string
    hostPort?: number
    status: EnvStatus
    createdAt: string
    httpUrl: string
    wsUrl: string
    idpBaseDomain?: string
}

/** The result of promoting a dev graph into a runtime environment: non-secret refs only. */
export interface PromotionResultDto
{
    graphName: string
    packageCount: number
    targetEnv: string
}

export interface BusinessUnitDto
{
    id: string
    name: string
    parent?: string
}

export interface UserPlacementDto
{
    principalId: string
    businessUnitId: string
}

export interface TeamDto
{
    id: string
    name: string
    businessUnitId: string
    idpGroups: string[]
    manualMembers: string[]
}

export interface RoleAssignmentDto
{
    role: string
    principalIds: string[]
    teamIds: string[]
}

export interface ProfileAssignmentDto
{
    profile: string
    principalIds: string[]
    teamIds: string[]
}

export interface RoleOverrideDto
{
    role: string
    concept: string
    action: string
    level: string
}

export interface ProfileOverrideDto
{
    profile: string
    concept: string
    field: string
    read: boolean
    update: boolean
    create: boolean
}

/** An environment's security setting: placement, teams, assignments and overrides. */
export interface SecurityModelDto
{
    businessUnits: BusinessUnitDto[]
    users: UserPlacementDto[]
    teams: TeamDto[]
    roleAssignments: RoleAssignmentDto[]
    profileAssignments: ProfileAssignmentDto[]
    roleOverrides: RoleOverrideDto[]
    profileOverrides: ProfileOverrideDto[]
}

export interface PrivilegeDto
{
    action: string
    concept: string
    level: string
}

export interface SecuredFieldDto
{
    concept: string
    field: string
}

export enum SecurityRoleKind
{
    Base = 'base',
    Package = 'package'
}

export interface SecurityRoleDto
{
    name: string
    kind: SecurityRoleKind
    package?: string
    defaults: PrivilegeDto[]
}

export interface SecurityConceptDto
{
    name: string
    package: string
    owned: boolean
}

export interface FieldAccessDto
{
    concept: string
    field: string
    read: boolean
    update: boolean
    create: boolean
}

export interface SecurityProfileDto
{
    name: string
    package: string
    defaults: FieldAccessDto[]
}

/** The security vocabulary of an environment: its roles, concepts, secured fields and profiles. */
export interface SecurityCatalogDto
{
    roles: SecurityRoleDto[]
    concepts: SecurityConceptDto[]
    securedFields: SecuredFieldDto[]
    profiles: SecurityProfileDto[]
}

export interface CreateAccountParams
{
    email: string
    principalId: string
    password: string
}

export interface GrantMutationDto
{
    subject: string
    role: string
    resourceKind?: string
    resourcePath?: string[]
}

// TODO(promote): move ConnectorCredentialsProtocol into @pragmatic-tech-ai/pragmatic-protocol AdminProtocol and delete these copies
/** The body of the connector-secret set (PUT .../admin/connector-credentials): the connector's secret reference and the secret. */
export interface SetConnectorCredentialsParams
{
    connectorId: string
    credentials: string
}

/** The non-secret read-back of a connector's credentials: which connector, and whether a secret is stored. Never the secret. */
export interface ConnectorCredentialsStatusDto
{
    connectorId: string
    configured: boolean
}

// TODO(promote): move SyncedGroupsProtocol into @pragmatic-tech-ai/pragmatic-protocol AdminProtocol and delete these copies
/** The body of the synced-group injection (PUT .../admin/synced-groups): the IdP group id and the FULL set of principal ids in it (an empty set removes the group). */
export interface InjectSyncedGroupParams
{
    group: string
    members: string[]
}

export interface TokenIssuedDto
{
    tokenRef: string
    token: string
    principalId: string
    scopes: string[]
    expiresAt: string | null
}

/** One HTTP answer: status plus the parsed JSON body (undefined when the body is not a JSON object). */
export interface ApiAnswer
{
    status: number
    body?: Record<string, unknown>
}

/** The approval a Supervised action queued (the 202 body's `approval`); `link` is absent from older consoles. */
export interface ActionApprovalDto
{
    id: string
    status: string
    action: string
    expiresAt: string
    link?: string
}

/** The result of invoking an agentic action: executed (with its result) or queued behind an owner approval. */
export interface ActionOutcome
{
    status: string
    approval?: ActionApprovalDto
    result?: Record<string, unknown>
}
