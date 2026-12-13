import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import
{
    EnvStatus, EnvType, Template, SecurityRoleKind,
    type EnvironmentDto, type PromotionResultDto, type SecurityModelDto, type SecurityCatalogDto,
    type CreateAccountParams, type GrantMutationDto, type TokenIssuedDto, type ApiAnswer, type ActionOutcome
} from '../wire-types.js'

/** The declared kind of one wire field; Optional marks a field the JSON may omit. */
enum Kind
{
    String = 'string',
    Number = 'number',
    Boolean = 'boolean',
    Array = 'array',
    Object = 'object',
    StringOrNull = 'string-or-null',
    OptionalString = 'optional-string',
    OptionalNumber = 'optional-number',
    OptionalArray = 'optional-array',
    OptionalObject = 'optional-object'
}

class WireFixtures
{
    // TODO(Task 2): re-pin these fixtures against a live backend response. Until the server-runtime client exists they
    // are representative samples derived from the console DTO source (pragmatic-tenant-admin environment-dto.ts and its
    // test) and the protocol wire-dtos, not captured traffic.
    private static readonly Dir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')
    private static readonly Extension = '.json'

    public static Load(name: string): Record<string, unknown>
    {
        return JSON.parse(readFileSync(join(WireFixtures.Dir, name + WireFixtures.Extension), 'utf8')) as Record<string, unknown>
    }
}

class WireShape
{
    private static readonly Optional = 'optional-'

    /** Asserts every declared field is present (unless optional) with the declared kind, and no undeclared field appears. */
    public static Assert<T>(fixture: Record<string, unknown>, shape: { [K in keyof T]-?: Kind }): void
    {
        const declared = Object.keys(shape)
        for (const key of Object.keys(fixture))
        {
            assert.ok(declared.includes(key), 'fixture field not declared by the type: ' + key)
        }
        for (const key of declared)
        {
            const kind = (shape as Record<string, Kind>)[key]
            const value = fixture[key]
            if (kind.startsWith(WireShape.Optional) && value === undefined)
            {
                continue
            }
            assert.ok(WireShape.Matches(kind, value), 'field ' + key + ' is not ' + kind)
        }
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
            case Kind.Array:
            case Kind.OptionalArray:
                return Array.isArray(value)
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
    public static Environment(): void
    {
        const f = WireFixtures.Load('environment')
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
        WireShape.Assert<PromotionResultDto>(WireFixtures.Load('promotion-result'), { graphName: Kind.String, packageCount: Kind.Number, targetEnv: Kind.String })
    }

    public static SecurityModel(): void
    {
        const f = WireFixtures.Load('security-model')
        WireShape.Assert<SecurityModelDto>(f, {
            businessUnits: Kind.Array, users: Kind.Array, teams: Kind.Array, roleAssignments: Kind.Array,
            profileAssignments: Kind.Array, roleOverrides: Kind.Array, profileOverrides: Kind.Array
        })
        const m = f as unknown as SecurityModelDto
        assert.equal(m.businessUnits[1].parent, 'bu-root')
        assert.equal(m.teams[0].idpGroups[0], 'sales')
        assert.equal(m.profileOverrides[0].read, true)
    }

    public static SecurityCatalog(): void
    {
        const f = WireFixtures.Load('security-catalog')
        WireShape.Assert<SecurityCatalogDto>(f, { roles: Kind.Array, concepts: Kind.Array, securedFields: Kind.Array, profiles: Kind.Array })
        const c = f as unknown as SecurityCatalogDto
        assert.equal(c.roles[0].kind, SecurityRoleKind.Base)
        assert.equal(c.roles[1].package, 'contoso-model')
        assert.equal(c.concepts[0].owned, true)
    }

    public static Account(): void
    {
        WireShape.Assert<CreateAccountParams>(WireFixtures.Load('create-account'), { email: Kind.String, principalId: Kind.String, password: Kind.String })
    }

    public static Grant(): void
    {
        WireShape.Assert<GrantMutationDto>(WireFixtures.Load('grant-mutation'), { subject: Kind.String, role: Kind.String, resourceKind: Kind.OptionalString, resourcePath: Kind.OptionalArray })
    }

    public static Token(): void
    {
        WireShape.Assert<TokenIssuedDto>(WireFixtures.Load('token-issued'), { tokenRef: Kind.String, token: Kind.String, principalId: Kind.String, scopes: Kind.Array, expiresAt: Kind.StringOrNull })
    }

    public static Answer(): void
    {
        WireShape.Assert<ApiAnswer>(WireFixtures.Load('api-answer'), { status: Kind.Number, body: Kind.OptionalObject })
    }

    public static Outcome(): void
    {
        const f = WireFixtures.Load('action-outcome')
        WireShape.Assert<ActionOutcome>(f, { status: Kind.String, approval: Kind.OptionalObject, result: Kind.OptionalObject })
        const o = f as unknown as ActionOutcome
        assert.equal(o.approval?.id, 'ap_1')
        assert.ok(o.approval?.link?.endsWith('ap_1'))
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
