import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SecurityCatalogDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import { BaseRole } from '@pragmatic-tech-ai/pragmatic-identity'
import { AccessControlAcceptancePlan } from '../access-control-acceptance-plan.js'

class AccessControlAcceptancePlanTests
{
    private static readonly Concept = 'sp1.task'
    private static readonly Who = { Owner: 'o-1', Reader: 'r-1', ManualMember: 'm-1', SyncedMember: 's-1' }

    private static Catalog(): SecurityCatalogDto
    {
        return { concepts: [{ name: AccessControlAcceptancePlanTests.Concept }] } as unknown as SecurityCatalogDto
    }

    public static Run(): void
    {
        const T = AccessControlAcceptancePlanTests
        const P = AccessControlAcceptancePlan
        test('Build nests a child business unit under the root and places both members in it', () =>
        {
            const model = P.Build(undefined, T.Catalog(), T.Concept, T.Who)
            const child = model.businessUnits.find(u => u.id === P.ChildUnitId)
            assert.ok(child?.parent !== undefined && model.businessUnits.some(u => u.id === child.parent && u.parent === undefined))
            for (const id of [T.Who.ManualMember, T.Who.SyncedMember])
            {
                assert.equal(model.users.find(u => u.principalId === id)?.businessUnitId, P.ChildUnitId)
            }
        })
        test('Build gives the manual team a roster and the synced team an IdP group, both holding Reader', () =>
        {
            const model = P.Build(undefined, T.Catalog(), T.Concept, T.Who)
            assert.deepEqual(model.teams.find(t => t.id === P.ManualTeamId)?.manualMembers, [T.Who.ManualMember])
            assert.deepEqual(model.teams.find(t => t.id === P.SyncedTeamId)?.idpGroups, [P.IdpGroup])
            const teams = model.roleAssignments.find(a => a.role === BaseRole.Reader)?.teamIds ?? []
            assert.ok(teams.includes(P.ManualTeamId) && teams.includes(P.SyncedTeamId))
        })
        test('Build is idempotent over its own output', () =>
        {
            const once = P.Build(undefined, T.Catalog(), T.Concept, T.Who)
            const twice = P.Build(once, T.Catalog(), T.Concept, T.Who)
            assert.equal(twice.teams.length, once.teams.length)
            assert.equal(twice.businessUnits.length, once.businessUnits.length)
        })
    }
}

AccessControlAcceptancePlanTests.Run()
