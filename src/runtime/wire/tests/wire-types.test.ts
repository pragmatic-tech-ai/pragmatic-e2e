import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import
{
    EnvStatus, EnvType, Template, SecurityRoleKind,
    type EnvironmentDto, type PromotionResultDto, type SecurityModelDto, type SecurityCatalogDto,
    type BusinessUnitDto, type UserPlacementDto, type TeamDto, type RoleAssignmentDto, type ProfileAssignmentDto, type RoleOverrideDto, type ProfileOverrideDto,
    type SecurityRoleDto, type PrivilegeDto, type SecurityConceptDto, type SecuredFieldDto, type SecurityProfileDto, type FieldAccessDto, type ActionApprovalDto,
    type CreateAccountParams, type GrantMutationDto, type TokenIssuedDto, type ApiAnswer, type ActionOutcome
} from '../wire-types.js'

/** The declared kind of one wire field; Optional marks a field the JSON may omit. */
enum Kind
{
    String = 'string',
    Number = 'number',
    Boolean = 'boolean',
    StringArray = 'string-array',
    Object = 'object',
    StringOrNull = 'string-or-null',
    OptionalString = 'optional-string',
    OptionalNumber = 'optional-number',
    OptionalStringArray = 'optional-string-array',
    OptionalObject = 'optional-object'
}

class WireFixtures
{
    // TODO(Task 2): re-pin these fixtures against a live backend response. Until the server-runtime client exists they
    // are representative samples derived from the console DTO source (pragmatic-tenant-admin environment-dto.ts and its
    // test) and the protocol wire-dtos, not captured traffic.
    private static readonly Dir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')
    private static readonly Extension = '.json'
    private static readonly Encoding = 'utf8'

    public static Load(name: string): Record<string, unknown>
    {
        return JSON.parse(readFileSync(join(WireFixtures.Dir, name + WireFixtures.Extension), WireFixtures.Encoding)) as Record<string, unknown>
    }
}

/** A nested element shape: every item of an array field (Items) or the object of an object field (Nested). */
class NestedSpec
{
    public constructor(public readonly Shape: Record<string, FieldSpec>, public readonly IsArray: boolean, public readonly IsOptional: boolean)
    {
    }
}

type FieldSpec = Kind | NestedSpec
type ShapeOf<T> = { [K in keyof T]-?: FieldSpec }

class WireShape
{
    private static readonly Optional = 'optional-'
    private static readonly NotDeclared = 'fixture field not declared by the type: '
    private static readonly FieldPrefix = 'field '
    private static readonly IsNot = ' is not '
    private static readonly Path = '.'
    private static readonly ItemOpen = '['
    private static readonly ItemClose = ']'
    private static readonly NotArray = ' is not an array'
    private static readonly NotObject = ' is not an object'

    public static Items<E>(shape: ShapeOf<E>): NestedSpec
    {
        return new NestedSpec(shape as Record<string, FieldSpec>, true, false)
    }

    public static Nested<E>(shape: ShapeOf<E>, optional: boolean): NestedSpec
    {
        return new NestedSpec(shape as Record<string, FieldSpec>, false, optional)
    }

    /** Asserts every declared field is present (unless optional) with the declared kind, recursing into nested shapes, and no undeclared field appears. */
    public static Assert<T>(fixture: Record<string, unknown>, shape: ShapeOf<T>): void
    {
        WireShape.AssertAt(fixture, shape as Record<string, FieldSpec>, '')
    }

    private static AssertAt(fixture: Record<string, unknown>, shape: Record<string, FieldSpec>, path: string): void
    {
        const declared = Object.keys(shape)
        for (const key of Object.keys(fixture))
        {
            assert.ok(declared.includes(key), WireShape.NotDeclared + path + key)
        }
        for (const key of declared)
        {
            const spec = shape[key]
            const value = fixture[key]
            const where = path + key
            if (spec instanceof NestedSpec)
            {
                WireShape.AssertNested(spec, value, where)
                continue
            }
            if (spec.startsWith(WireShape.Optional) && value === undefined)
            {
                continue
            }
            assert.ok(WireShape.Matches(spec, value), WireShape.FieldPrefix + where + WireShape.IsNot + spec)
        }
    }

    private static AssertNested(spec: NestedSpec, value: unknown, where: string): void
    {
        if (value === undefined && spec.IsOptional)
        {
            return
        }
        if (spec.IsArray)
        {
            assert.ok(Array.isArray(value), where + WireShape.NotArray)
            ;(value as unknown[]).forEach((item, i) =>
            {
                const at = where + WireShape.ItemOpen + i + WireShape.ItemClose + WireShape.Path
                assert.ok(typeof item === 'object' && item !== null, at + WireShape.NotObject)
                WireShape.AssertAt(item as Record<string, unknown>, spec.Shape, at)
            })
            return
        }
        assert.ok(typeof value === 'object' && value !== null, where + WireShape.NotObject)
        WireShape.AssertAt(value as Record<string, unknown>, spec.Shape, where + WireShape.Path)
    }

    private static Matches(kind: Kind, value: unknown): boolean
    {
        switch (kind)
        {
            case Kind.String:
            case Kind.OptionalString:
                return typeof value === 'string'
            case Kind.Number:
            case Kind.OptionalNumber:
                return typeof value === 'number'
            case Kind.Boolean:
                return typeof value === 'boolean'
            case Kind.StringArray:
                return Array.isArray(value) && value.every(v => typeof v === 'string')
            case Kind.OptionalStringArray:
                return Array.isArray(value) && value.every(v => typeof v === 'string')
            case Kind.Object:
            case Kind.OptionalObject:
                return typeof value === 'object' && value !== null
            case Kind.StringOrNull:
                return value === null || typeof value === 'string'
        }
    }
}

class WireTypesTest
{
    private static readonly EnvironmentFixture = 'environment'
    private static readonly PromotionFixture = 'promotion-result'
    private static readonly ModelFixture = 'security-model'
    private static readonly CatalogFixture = 'security-catalog'
    private static readonly AccountFixture = 'create-account'
    private static readonly GrantFixture = 'grant-mutation'
    private static readonly TokenFixture = 'token-issued'
    private static readonly AnswerFixture = 'api-answer'
    private static readonly OutcomeFixture = 'action-outcome'
    private static readonly RootUnit = 'bu-root'
    private static readonly SalesGroup = 'sales'
    private static readonly ContosoPackage = 'contoso-model'
    private static readonly ApprovalId = 'ap_1'

    public static Environment(): void
    {
        const f = WireFixtures.Load(WireTypesTest.EnvironmentFixture)
        WireShape.Assert<EnvironmentDto>(f, {
            name: Kind.String, template: Kind.String, type: Kind.String, environmentId: Kind.String,
            hiveId: Kind.OptionalString, tenantId: Kind.OptionalString, hostPort: Kind.OptionalNumber,
            status: Kind.String, createdAt: Kind.String, httpUrl: Kind.String, wsUrl: Kind.String, idpBaseDomain: Kind.OptionalString
        })
        const dto = f as unknown as EnvironmentDto
        assert.equal(dto.template, Template.RuntimePostgres)
        assert.equal(dto.type, EnvType.Runtime)
        assert.equal(dto.status, EnvStatus.Running)
    }

    public static Promotion(): void
    {
        WireShape.Assert<PromotionResultDto>(WireFixtures.Load(WireTypesTest.PromotionFixture), { graphName: Kind.String, packageCount: Kind.Number, targetEnv: Kind.String })
    }

    public static SecurityModel(): void
    {
        const f = WireFixtures.Load(WireTypesTest.ModelFixture)
        WireShape.Assert<SecurityModelDto>(f, {
            businessUnits: WireShape.Items<BusinessUnitDto>({ id: Kind.String, name: Kind.String, parent: Kind.OptionalString }),
            users: WireShape.Items<UserPlacementDto>({ principalId: Kind.String, businessUnitId: Kind.String }),
            teams: WireShape.Items<TeamDto>({ id: Kind.String, name: Kind.String, businessUnitId: Kind.String, idpGroups: Kind.StringArray, manualMembers: Kind.StringArray }),
            roleAssignments: WireShape.Items<RoleAssignmentDto>({ role: Kind.String, principalIds: Kind.StringArray, teamIds: Kind.StringArray }),
            profileAssignments: WireShape.Items<ProfileAssignmentDto>({ profile: Kind.String, principalIds: Kind.StringArray, teamIds: Kind.StringArray }),
            roleOverrides: WireShape.Items<RoleOverrideDto>({ role: Kind.String, concept: Kind.String, action: Kind.String, level: Kind.String }),
            profileOverrides: WireShape.Items<ProfileOverrideDto>({ profile: Kind.String, concept: Kind.String, field: Kind.String, read: Kind.Boolean, update: Kind.Boolean, create: Kind.Boolean })
        })
        const m = f as unknown as SecurityModelDto
        assert.equal(m.businessUnits[1].parent, WireTypesTest.RootUnit)
        assert.equal(m.teams[0].idpGroups[0], WireTypesTest.SalesGroup)
        assert.equal(m.profileOverrides[0].read, true)
    }

    public static SecurityCatalog(): void
    {
        const f = WireFixtures.Load(WireTypesTest.CatalogFixture)
        const fieldAccess = { concept: Kind.String, field: Kind.String, read: Kind.Boolean, update: Kind.Boolean, create: Kind.Boolean }
        WireShape.Assert<SecurityCatalogDto>(f, {
            roles: WireShape.Items<SecurityRoleDto>({
                name: Kind.String, kind: Kind.String, package: Kind.OptionalString,
                defaults: WireShape.Items<PrivilegeDto>({ action: Kind.String, concept: Kind.String, level: Kind.String })
            }),
            concepts: WireShape.Items<SecurityConceptDto>({ name: Kind.String, package: Kind.String, owned: Kind.Boolean }),
            securedFields: WireShape.Items<SecuredFieldDto>({ concept: Kind.String, field: Kind.String }),
            profiles: WireShape.Items<SecurityProfileDto>({ name: Kind.String, package: Kind.String, defaults: WireShape.Items<FieldAccessDto>(fieldAccess) })
        })
        const c = f as unknown as SecurityCatalogDto
        assert.equal(c.roles[0].kind, SecurityRoleKind.Base)
        assert.equal(c.roles[1].package, WireTypesTest.ContosoPackage)
        assert.equal(c.concepts[0].owned, true)
    }

    public static Account(): void
    {
        WireShape.Assert<CreateAccountParams>(WireFixtures.Load(WireTypesTest.AccountFixture), { email: Kind.String, principalId: Kind.String, password: Kind.String })
    }

    public static Grant(): void
    {
        WireShape.Assert<GrantMutationDto>(WireFixtures.Load(WireTypesTest.GrantFixture), { subject: Kind.String, role: Kind.String, resourceKind: Kind.OptionalString, resourcePath: Kind.OptionalStringArray })
    }

    public static Token(): void
    {
        WireShape.Assert<TokenIssuedDto>(WireFixtures.Load(WireTypesTest.TokenFixture), { tokenRef: Kind.String, token: Kind.String, principalId: Kind.String, scopes: Kind.StringArray, expiresAt: Kind.StringOrNull })
    }

    public static Answer(): void
    {
        WireShape.Assert<ApiAnswer>(WireFixtures.Load(WireTypesTest.AnswerFixture), { status: Kind.Number, body: Kind.OptionalObject })
    }

    public static Outcome(): void
    {
        const f = WireFixtures.Load(WireTypesTest.OutcomeFixture)
        WireShape.Assert<ActionOutcome>(f, {
            status: Kind.String,
            approval: WireShape.Nested<ActionApprovalDto>({ id: Kind.String, status: Kind.String, action: Kind.String, expiresAt: Kind.String, link: Kind.OptionalString }, true),
            result: Kind.OptionalObject
        })
        const o = f as unknown as ActionOutcome
        assert.equal(o.approval?.id, WireTypesTest.ApprovalId)
        assert.ok(o.approval?.link?.endsWith(WireTypesTest.ApprovalId))
    }
}

test('test_wire_types_match_captured_responses', () =>
{
    WireTypesTest.Environment()
    WireTypesTest.Promotion()
    WireTypesTest.SecurityModel()
    WireTypesTest.SecurityCatalog()
    WireTypesTest.Account()
    WireTypesTest.Grant()
    WireTypesTest.Token()
    WireTypesTest.Answer()
    WireTypesTest.Outcome()
})
