import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SecurityCatalogDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import { AccessLevel, BaseRole, PrivilegeAction } from '@pragmatic-tech-ai/pragmatic-identity'
import { AcceptanceAppBuilder } from '../acceptance-app-builder.js'
import { RicherFixtureAccessControlPlan } from '../richer-fixture-access-control-plan.js'

class RicherFixtureAccessControlPlanTests
{
    private static readonly Who = { Owner: 'o-1', Reader: 'r-1', ManualMember: 'm-1', SyncedMember: 's-1' }
    private static readonly QualifiedProfile = 'sp1.Compensation'

    private static Catalog(withField: boolean = true): SecurityCatalogDto
    {
        const B = AcceptanceAppBuilder
        return {
            roles: [],
            concepts: [B.TaskConcept, B.PersonConcept, B.ProjectConcept].map(name => ({ name })),
            securedFields: withField ? [{ concept: B.PersonConcept, field: B.SalaryField }] : [],
            profiles: [{ name: RicherFixtureAccessControlPlanTests.QualifiedProfile, package: 'sp1', defaults: [{ concept: B.PersonConcept, field: B.SalaryField, read: true, update: true, create: true }] }],
        } as unknown as SecurityCatalogDto
    }

    public static Run(): void
    {
        const T = RicherFixtureAccessControlPlanTests
        const B = AcceptanceAppBuilder
        test('Build assigns the Compensation profile to the owner only, so the reader cannot see the secured field', () =>
        {
            const model = RicherFixtureAccessControlPlan.Build(undefined, T.Catalog(), T.Who)
            const holders = model.profileAssignments.filter(a => a.profile === T.QualifiedProfile).flatMap(a => a.principalIds)
            assert.deepEqual(holders, [T.Who.Owner])
        })
        test('Build gives the reader organization read on person but only user-depth read on the owned project', () =>
        {
            const model = RicherFixtureAccessControlPlan.Build(undefined, T.Catalog(), T.Who)
            const level = (concept: string): string | undefined => model.roleOverrides.find(o => o.role === BaseRole.Reader && o.concept === concept && o.action === PrivilegeAction.Read)?.level
            assert.equal(level(B.PersonConcept), AccessLevel.Organization)
            assert.equal(level(B.ProjectConcept), AccessLevel.User)
            assert.equal(level(B.TaskConcept), AccessLevel.Organization)
        })
        test('Build keeps the tier-1 teams from the access-control acceptance plan', () =>
        {
            const model = RicherFixtureAccessControlPlan.Build(undefined, T.Catalog(), T.Who)
            assert.ok(model.teams.length >= 2)
        })
        test('Build is idempotent over its own output', () =>
        {
            const once = RicherFixtureAccessControlPlan.Build(undefined, T.Catalog(), T.Who)
            assert.deepEqual(RicherFixtureAccessControlPlan.Build(once, T.Catalog(), T.Who), once)
        })
        test('Build rejects a catalog that does not declare the secured field', () =>
        {
            assert.throws(() => RicherFixtureAccessControlPlan.Build(undefined, T.Catalog(false), T.Who))
        })
    }
}

RicherFixtureAccessControlPlanTests.Run()
