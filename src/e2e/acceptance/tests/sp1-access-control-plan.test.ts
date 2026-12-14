import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SecurityCatalogDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import { BaseRole } from '@pragmatic-tech-ai/pragmatic-identity'
import { Sp1AccessControlPlan } from '../sp1-access-control-plan.js'

class Sp1AccessControlPlanTests
{
    private static readonly Owner = 'e2e-owner-aa'
    private static readonly Reader = 'e2e-reader-bb'
    private static readonly Ungranted = 'e2e-ungranted-cc'
    private static readonly Concept = 'sp1.task'
    private static readonly ShortName = 'task'
    private static readonly Absent = 'nothing'

    private static Catalog(): SecurityCatalogDto
    {
        return { concepts: [{ name: Sp1AccessControlPlanTests.Concept }] } as unknown as SecurityCatalogDto
    }

    public static Run(): void
    {
        const T = Sp1AccessControlPlanTests
        test('Build makes the owner administrator and the reader read-only; the ungranted account is in neither', () =>
        {
            const model = Sp1AccessControlPlan.Build(undefined, T.Catalog(), T.ShortName, T.Owner, T.Reader)
            const holders = (role: string): string[] => model.roleAssignments.filter(a => a.role === role).flatMap(a => a.principalIds)
            assert.deepEqual(holders(BaseRole.Reader), [T.Reader])
            assert.ok(holders(BaseRole.SystemAdministrator).includes(T.Owner))
            assert.ok(!model.roleAssignments.some(a => a.principalIds.includes(T.Ungranted)))
            assert.ok(model.roleOverrides.some(o => o.concept === T.Concept))
        })
        test('Build rejects a concept the catalog lacks', () =>
        {
            assert.throws(() => Sp1AccessControlPlan.Build(undefined, T.Catalog(), T.Absent, T.Owner, T.Reader))
        })
    }
}

Sp1AccessControlPlanTests.Run()
