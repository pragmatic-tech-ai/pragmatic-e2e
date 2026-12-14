import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NodeFsStorage } from '@pragmatic-tech-ai/todl-runtime/node'
import type { IStorage } from '@pragmatic-tech-ai/todl-runtime'
import {
    parseManifest,
    ProjectModelProvider,
    ConceptUiGenerationService,
    ConceptListViewGenerator,
    ConceptFormGenerator,
    ConceptCrudViewModelGenerator,
} from '@pragmatic-tech-ai/todl'
import type { IPackageSource, ProjectManifest } from '@pragmatic-tech-ai/todl'
import { TodlProjectBuildManager } from '@pragmatic-tech-ai/todl/todl-build-system'
import { EmptyPackageSource, ScratchBuildStorage } from './hello-app-builder.js'
import { Sp1AppBuilder, BuiltSp1App } from './sp1-app-builder.js'
import { TodlRemoteBuildRegistry } from './todl-remote-build-registry.js'

/**
 * Builds the richer access-control-acceptance fixture: the sp1 `task` concept (unchanged, so every existing acceptance step keeps
 * working) plus a `person` concept carrying a SECURED `salary` field (and the `Compensation` profile that grants it), an
 * OWNED `project` concept (record-level scope, so per-row sharing is meaningful) and a reified `assignment` edge concept
 * linking person to project (an edge is visible only when both endpoints are). The UI is generated for the three
 * user-facing concepts and built through the same `html-bundle-remote` pipeline as `Sp1AppBuilder`.
 */
export class AcceptanceAppBuilder
{
    public static readonly TaskConcept = Sp1AppBuilder.Concept
    public static readonly PersonConcept = 'sp1.person'
    public static readonly ProjectConcept = 'sp1.project'
    public static readonly AssignmentConcept = 'sp1.assignment'
    public static readonly GeneratedConcepts: readonly string[] = [AcceptanceAppBuilder.TaskConcept, AcceptanceAppBuilder.PersonConcept, AcceptanceAppBuilder.ProjectConcept]
    public static readonly NameField = 'name'
    public static readonly SalaryField = 'salary'
    public static readonly FromField = 'from'
    public static readonly ToField = 'to'
    public static readonly RoleField = 'role'
    public static readonly ProfileName = 'Compensation'

    private static readonly FlavorId = 'html-bundle-remote'
    private static readonly BuildSystemId = 'html-bundle'
    private static readonly ManifestFile = 'project.plexus'
    private static readonly ModelFile = 'model.acceptance.todl'
    private static readonly Utf8 = 'utf8'
    private static readonly ScratchPrefix = 'acceptance-app-'
    private static readonly ProjectDir = 'project'
    private static readonly ScratchOutName = 'scratch'
    private static readonly BuildFailed = 'remote build failed: '
    private static readonly AppName = 'acceptance'
    private static readonly ProjectType = 'application'
    private static readonly ProjectName = 'acceptance-app'
    private static readonly PackageVersion = '0.1.0'

    private static readonly ProjectManifestText = JSON.stringify({
        type: AcceptanceAppBuilder.ProjectType,
        name: AcceptanceAppBuilder.ProjectName,
        version: 1,
        id: AcceptanceAppBuilder.ProjectName,
        packageVersion: AcceptanceAppBuilder.PackageVersion,
    })

    // The `task` concept text mirrors Sp1AppBuilder's private ModelText (not shared: it is private there and sp1 stays untouched).
    private static readonly ModelText = [
            'namespace sp1',
            '{',
            '    concept task',
            '    {',
            '        title : string;',
            '        priority : integer?;',
            '        done : boolean?;',
            '    }',
            '',
            '    concept person',
            '    {',
            '        name : string;',
            '        secured salary : number?;',
            '    }',
            '',
            '    concept project : todl.system.Owned',
            '    {',
            '        name : string;',
            '    }',
            '',
            '    concept assignment',
            '    {',
            '        from : person;',
            '        to : project;',
            '        role : string?;',
            '    }',
            '',
            '    operator ==> : assignment (from, to);',
            '',
            '    profile Compensation',
            '    {',
            '        person.salary : read, update, create;',
            '    }',
            '',
            '    model AcceptanceModel : sp1',
            '    {',
            '    }',
            '}',
            '',
        ].join('\n')

    /** The TODL source of the fixture model (the sp1 task, plus person/project/assignment, the secured field and its profile). */
    public static ModelSource(): string
    {
        return AcceptanceAppBuilder.ModelText
    }

    /** Runs the generation + remote build and returns the deploy request source. The caller disposes the result. */
    public static async Build(): Promise<BuiltSp1App>
    {
        const C = AcceptanceAppBuilder
        const root = mkdtempSync(join(tmpdir(), C.ScratchPrefix))
        const projectDir = join(root, C.ProjectDir)
        const project = new NodeFsStorage(projectDir)
        await project.CreateDirectory('')
        await project.WriteText(C.ManifestFile, C.ProjectManifestText)
        await project.WriteText(C.ModelFile, C.ModelSource())

        const manifest = parseManifest(readFileSync(join(projectDir, C.ManifestFile), C.Utf8))
        const source = new EmptyPackageSource()
        await Sp1AppBuilder.Scaffold(project, manifest, source)
        await C.GenerateUi(project, manifest, source)

        const manager = new TodlProjectBuildManager(await TodlRemoteBuildRegistry.Create(), new ScratchBuildStorage(join(root, C.ScratchOutName), project))
        const { Result: result } = await manager.Build({
            Project: project,
            Manifest: manifest,
            BuildSystemId: C.BuildSystemId,
            BuildFlavorId: C.FlavorId,
            Source: source,
            Options: { Remote: { AppName: C.AppName } },
        })
        if (!result.Ok || result.OutputPath === undefined)
        {
            throw new Error(C.BuildFailed + JSON.stringify(result.Diagnostics))
        }
        return new BuiltSp1App(root, result.OutputPath)
    }

    private static async GenerateUi(project: IStorage, manifest: ProjectManifest, source: IPackageSource): Promise<void>
    {
        const service = new ConceptUiGenerationService([
            new ConceptListViewGenerator(),
            new ConceptFormGenerator(),
            new ConceptCrudViewModelGenerator(),
        ])
        const model = new ProjectModelProvider(project, manifest, source)
        for (const concept of AcceptanceAppBuilder.GeneratedConcepts)
        {
            await service.GenerateFor(project, manifest, model, concept)
        }
    }
}
