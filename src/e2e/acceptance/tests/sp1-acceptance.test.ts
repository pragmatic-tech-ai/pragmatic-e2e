import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Evidence, EvidenceFilter } from '../../../journey/evidence.js'
import { EnvironmentSetupLeg } from '../../../journey/legs/environment-setup-leg.js'
import { NodeProcessRunner } from '../../../journey/live/process-runner.js'
import { AcceptanceComposition, type ComposedScenario } from '../../../runtime/backend/acceptance-composition.js'
import { BackendSelector } from '../../../runtime/backend/backend-select.js'
import { LiveGate } from '../../../runtime/backend/live-gate.js'
import { PlexusLegRunnerOptions } from '../../../runtime/client/plexus-leg-runner.js'
import { AccountKind } from '../../../runtime/server/account-minter.js'
import { AppDataClient, AppDataDeniedError } from '../../../runtime/server/app-data-client.js'
import { DeployClient } from '../../../runtime/server/deploy-client.js'
import { EnvType, Template } from '../../../runtime/wire/wire-types.js'
import { Sp1AppBuilder, type BuiltSp1App } from '../sp1-app-builder.js'
import { Sp1AccessControlPlan } from '../sp1-access-control-plan.js'

/**
 * SP1 acceptance: generate a per-concept CRUD app, configure roles live, admin CRUD + reader RBAC denial.
 *
 * Live (kind) only, gated by `LiveGate`. Provisions an environment, deploys the generated bundle over the runtime
 * websocket (`DeployClient`), sets the per-concept security model (`AdminSetSecurityModel`: owner = System Administrator,
 * reader = Reader), then drives create/read/update/delete as the owner and asserts the reader (write) and an ungranted
 * account (write and read) are refused with `AppDataDeniedError`.
 */
class Sp1Acceptance
{
    public static readonly Title = 'SP1 acceptance: generate a per-concept CRUD app, configure roles live, admin CRUD + reader RBAC denial'
    public static readonly TimeoutMs = 30 * 60_000
    public static readonly EvidencePrefix = 'sp1-evidence-'
    private static readonly TitleValue = 'write the acceptance'
    private static readonly UpdatedTitleValue = 'write the acceptance, twice'
    private static readonly PriorityValue = 1
    private static readonly UpdatedPriorityValue = 2
    private static readonly ReadAll = 'MATCH (n:task) RETURN n.title'
    private static readonly MissingEnvironments = 'the composition exposes no environments/accounts for live role configuration'
    private static readonly OwnerCreateFailed = 'owner create failed: '
    private static readonly OwnerReadMissing = 'owner read-back did not return the created row'
    private static readonly OwnerUpdateMissing = 'owner read-back did not return the updated row'
    private static readonly OwnerDeleteStillThere = 'owner delete left the row readable'
    private static readonly ReaderReadDenied = 'reader read must succeed (Reader role scoping)'
    private static readonly ReaderWriteAllowed = 'reader write must be denied'
    private static readonly UngrantedWriteAllowed = 'ungranted write must be denied'
    private static readonly UngrantedReadAllowed = 'ungranted read must be denied'

    public static async Run(): Promise<void>
    {
        const C = Sp1Acceptance
        let folder: string | undefined
        let composed: ComposedScenario | undefined
        let built: BuiltSp1App | undefined
        try
        {
            folder = mkdtempSync(join(tmpdir(), C.EvidencePrefix))
            const plexus = new PlexusLegRunnerOptions(process.env[LiveGate.PlexusRepoVar] ?? '', new NodeProcessRunner(), new Evidence(folder, new EvidenceFilter([], [])))
            composed = await AcceptanceComposition.Compose(BackendSelector.SelectBackend(process.env), process.env, plexus)
            const environments = composed.Environments
            const accounts = composed.Accounts
            const ownerApi = composed.Owner
            if (environments === undefined || accounts === undefined || ownerApi === undefined)
            {
                throw new Error(C.MissingEnvironments)
            }
            built = await Sp1AppBuilder.Build()
            const params = built.DeployParams()
            const spec = { Name: EnvironmentSetupLeg.Environment, Template: Template.RuntimePostgres, Type: EnvType.Runtime }
            await composed.Scenario.Run(spec, async (_session, provisioned) =>
            {
                const handle = provisioned.Handle
                const owner = provisioned.Credentials
                const env = spec.Name
                const ownerPrincipal = owner.AccountPrincipalId

                // 1. Deploy the generated bundle as the tenant owner (path b, over the runtime websocket).
                await new DeployClient(ownerApi, handle.RuntimeWsUrl).Deploy(env, params)

                // 2. Mint the reader and an ungranted account, then configure the per-concept security model live.
                const reader = await accounts.Mint(env, handle.EnvironmentId, handle.AppUrl, AccountKind.Reader)
                const ungranted = await accounts.Mint(env, handle.EnvironmentId, handle.AppUrl, AccountKind.Ungranted)
                const catalog = await environments.AdminGetSecurityCatalog(env)
                const current = await environments.AdminGetSecurityModel(env)
                await environments.AdminSetSecurityModel(env, Sp1AccessControlPlan.Build(current, catalog, Sp1AppBuilder.Concept, ownerPrincipal, reader.PrincipalId))

                // 3. Owner: admin CRUD succeeds.
                const ownerData = AppDataClient.FromTokenFile(handle.RuntimeWsUrl, owner.AccountTokenFile)
                const id = await ownerData.Create(env, Sp1AppBuilder.Concept, C.Fields(C.TitleValue, C.PriorityValue))
                assert.ok(id.length > 0, C.OwnerCreateFailed + id)
                assert.ok(C.Holds(await ownerData.Read(env, C.ReadAll), C.TitleValue), C.OwnerReadMissing)
                await ownerData.Update(env, Sp1AppBuilder.Concept, id, C.Fields(C.UpdatedTitleValue, C.UpdatedPriorityValue))
                assert.ok(C.Holds(await ownerData.Read(env, C.ReadAll), C.UpdatedTitleValue), C.OwnerUpdateMissing)

                // 4. Reader and ungranted: RBAC denies (fail-closed).
                const readerData = AppDataClient.FromTokenFile(handle.RuntimeWsUrl, reader.TokenFile)
                await assert.rejects(readerData.Create(env, Sp1AppBuilder.Concept, C.Fields(C.TitleValue, C.PriorityValue)), AppDataDeniedError, C.ReaderWriteAllowed)
                assert.ok(C.Holds(await readerData.Read(env, C.ReadAll), C.UpdatedTitleValue), C.ReaderReadDenied)
                const ungrantedData = AppDataClient.FromTokenFile(handle.RuntimeWsUrl, ungranted.TokenFile)
                await assert.rejects(ungrantedData.Create(env, Sp1AppBuilder.Concept, C.Fields(C.TitleValue, C.PriorityValue)), AppDataDeniedError, C.UngrantedWriteAllowed)
                await assert.rejects(ungrantedData.Read(env, C.ReadAll), AppDataDeniedError, C.UngrantedReadAllowed)

                // 5. Owner deletes; the row is gone.
                await ownerData.Delete(env, Sp1AppBuilder.Concept, id)
                assert.ok(!C.Holds(await ownerData.Read(env, C.ReadAll), C.UpdatedTitleValue), C.OwnerDeleteStillThere)
            })
        }
        finally
        {
            built?.Dispose()
            await composed?.Close()
            if (folder !== undefined)
            {
                rmSync(folder, { recursive: true, force: true })
            }
        }
    }

    private static Fields(title: string, priority: number): Record<string, unknown>
    {
        return { [Sp1AppBuilder.TitleField]: title, [Sp1AppBuilder.PriorityField]: priority, [Sp1AppBuilder.DoneField]: false }
    }

    private static Holds(data: { rows: unknown[][] }, title: string): boolean
    {
        return JSON.stringify(data.rows).includes(title)
    }
}

test(Sp1Acceptance.Title, { skip: LiveGate.SkipUnlessLive(process.env), timeout: Sp1Acceptance.TimeoutMs }, async () =>
{
    await Sp1Acceptance.Run()
})
