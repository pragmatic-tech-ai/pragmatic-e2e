import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compilePackage } from '@pragmatic-tech-ai/todl'
import { AcceptanceAppBuilder } from '../acceptance-app-builder.js'

class AcceptanceAppBuilderTests
{
    private static readonly SourceUri = 'acceptance.todl'
    private static readonly PackageId = 'acceptance-app'
    private static readonly PackageVersion = '1.0.0'

    private static Compile(): ReturnType<typeof compilePackage>
    {
        const T = AcceptanceAppBuilderTests
        return compilePackage([], [{ uri: T.SourceUri, text: AcceptanceAppBuilder.ModelSource() }], { id: T.PackageId, version: T.PackageVersion })
    }

    public static Run(): void
    {
        const T = AcceptanceAppBuilderTests
        const B = AcceptanceAppBuilder
        test('the model source compiles cleanly', () =>
        {
            const out = T.Compile()
            assert.ok(out.ok, JSON.stringify(out.errors))
        })
        test('the model keeps the sp1 task concept and adds person, project and an edge concept', () =>
        {
            const security = T.Compile().package!.Security
            assert.deepEqual(B.GeneratedConcepts, [B.TaskConcept, B.PersonConcept, B.ProjectConcept])
            assert.ok(security.OwnedConcepts.includes(B.ProjectConcept))
            assert.ok(security.EdgeConcepts.some(e => e.Concept === B.AssignmentConcept))
        })
        test('the person salary is a secured field with a profile granting it', () =>
        {
            const security = T.Compile().package!.Security
            assert.deepEqual(security.SecuredFields, [{ Concept: B.PersonConcept, Field: B.SalaryField }])
            const profile = security.FieldProfiles.find(p => p.Name.endsWith(B.ProfileName))
            assert.ok(profile?.Fields.some(f => f.Concept === B.PersonConcept && f.Field === B.SalaryField && f.Read))
        })
    }
}

AcceptanceAppBuilderTests.Run()
