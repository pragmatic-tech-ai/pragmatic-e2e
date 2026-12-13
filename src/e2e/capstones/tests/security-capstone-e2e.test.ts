import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TeamMemberOrigin } from '@pragmatic-tech-ai/pragmatic-protocol'
import { Evidence, EvidenceFilter } from '../../../journey/evidence.js'
import { EnvironmentSetupLeg } from '../../../journey/legs/environment-setup-leg.js'
import { NodeProcessRunner } from '../../../journey/live/process-runner.js'
import { KindScenarioComposition, type ComposedScenario } from '../../../runtime/backend/kind-scenario-composition.js'
import { KindStackBackend } from '../../../runtime/backend/kind-stack-backend.js'
import { LiveGate } from '../../../runtime/backend/live-gate.js'
import { PlexusLegRunnerOptions } from '../../../runtime/client/plexus-leg-runner.js'
import { AccountKind } from '../../../runtime/server/account-minter.js'
import { AppDataClient, AppDataDeniedError } from '../../../runtime/server/app-data-client.js'
import { ConnectorSecretClient } from '../../../runtime/server/connector-secret-client.js'
import { DeployClient } from '../../../runtime/server/deploy-client.js'
import { StackLoopGraphs } from '../../../runtime/server/loop-environments.js'
import { SyncedGroupClient } from '../../../runtime/server/synced-group-client.js'
import { UpgradeClient } from '../../../runtime/server/upgrade-client.js'
import { EnvType, Template } from '../../../runtime/wire/wire-types.js'
import { SecurityCapstonePlan } from '../security-capstone-plan.js'
import { Sp1AppBuilder, type BuiltSp1App } from '../sp1-app-builder.js'

/**
 * Platform security capstone (full tier-1 breadth), live (kind) only, gated by `LiveGate`.
 *
 * Provisions a runtime environment, deploys the generated sp1 bundle, then asserts through the owner's tenant API and the
 * runtime websocket: a security-change record for the deploy (`AdminListSecurityChanges`), a business-unit tree with a manual
 * team and a synced (injected IdP group) team whose Reader role drives access (`AdminSetSecurityModel`,
 * `AdminListTeamMembers`, `SyncedGroupClient`), admin CRUD plus RBAC denial for an ungranted principal (`AppDataClient`),
 * connector credential set and non-secret status (`ConnectorSecretClient`), role overrides surviving a second-version
 * deploy (`UpgradeClient`), and a dev-environment graph promoted into the runtime environment by the owner (`StackLoopGraphs`).
 *
 * Dropped with a named note (the generated sp1 app and the two-runtime seam cannot reach them, so they are not faked):
 * DROPPED-secured-fields (the sp1 concept declares no secured field or field profile, so the catalog carries none),
 * DROPPED-sharing and DROPPED-hidden-edges (record sharing and edge-visibility are exercised through relationship data the
 * AppDataClient CRUD seam does not write; the sp1 model has a single concept with no edges).
 */
class SecurityCapstone
{
    public static readonly Title = 'platform security capstone: tier-1 breadth (teams, synced groups, connector creds, upgrade survival)'
    public static readonly TimeoutMs = 45 * 60_000
    private static readonly EvidencePrefix = 'security-evidence-'
    private static readonly UpgradedVersion = '0.2.0'
    private static readonly ConnectorId = 'capstone-connector'
    private static readonly DevEnvName = 'capstone-dev'
    private static readonly DevGraph = 'capstone-graph'
    private static readonly DevGraphDescription = 'security capstone dev graph'
    private static readonly SecretBytes = 16
    private static readonly SecretEncoding = 'hex'
    private static readonly RowTitle = 'security capstone row'
    private static readonly ReadAll = 'MATCH (n:task) RETURN n.title'
    private static readonly MissingEnvironments = 'the composition exposes no environments/accounts/owner for live security configuration'
    private static readonly NoSecurityChange = 'deploy recorded no security change for the app'
    private static readonly ManualMissing = 'manual team roster member missing or not Manual origin'
    private static readonly SyncedMissing = 'injected group member missing or not Synced origin'
    private static readonly ManualCannotRead = 'manual team member must read via the team Reader role'
    private static readonly SyncedCannotRead = 'synced team member must read via the injected group'
    private static readonly SyncedWriteAllowed = 'synced team member write must be denied (Reader is read-only)'
    private static readonly UngrantedReadAllowed = 'ungranted principal read must be denied'
    private static readonly UngrantedWriteAllowed = 'ungranted principal write must be denied'
    private static readonly OwnerCannotWrite = 'owner create returned no id'
    private static readonly ConnectorBefore = 'connector must start unconfigured'
    private static readonly ConnectorAfter = 'connector must report configured after Set'
    private static readonly OverrideLost = 'role overrides did not survive the upgrade'
    private static readonly UpgradeReadLost = 'reader lost read access after the upgrade'
    private static readonly PromoteWrongTarget = 'promote into the runtime environment reported a different target'
    private static readonly DevNeverReady = 'dev environment did not accept a graph within the readiness window'
    private static readonly ReadyTimeoutMs = 120_000
    private static readonly ReadyIntervalMs = 3_000
    private static readonly NoConceptOverride = 'the security model carries no role override for the deployed concept before the upgrade'

    public static async Run(): Promise<void>
    {
        const C = SecurityCapstone
        let folder: string | undefined
        let composed: ComposedScenario | undefined
        let built: BuiltSp1App | undefined
        try
        {
            folder = mkdtempSync(join(tmpdir(), C.EvidencePrefix))
            const plexus = new PlexusLegRunnerOptions(process.env[LiveGate.PlexusRepoVar] ?? '', new NodeProcessRunner(), new Evidence(folder, new EvidenceFilter([], [])))
            composed = await KindScenarioComposition.Compose(new KindStackBackend(), plexus)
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
                const deploy = new DeployClient(ownerApi, handle.RuntimeWsUrl)

                // 1. Deploy the generated bundle; the deploy records a security change for the app.
                await deploy.Deploy(env, params)
                assert.ok((await environments.AdminListSecurityChanges(env)).some(c => c.delivery === params.appName), C.NoSecurityChange)

                // 2. Mint the principals, then configure the tier-1 model: business-unit tree, manual team, synced team.
                const reader = await accounts.Mint(env, handle.EnvironmentId, handle.AppUrl, AccountKind.Reader)
                const manual = await accounts.Mint(env, handle.EnvironmentId, handle.AppUrl, AccountKind.Ungranted)
                const synced = await accounts.Mint(env, handle.EnvironmentId, handle.AppUrl, AccountKind.Ungranted)
                const ungranted = await accounts.Mint(env, handle.EnvironmentId, handle.AppUrl, AccountKind.Ungranted)
                const catalog = await environments.AdminGetSecurityCatalog(env)
                const current = await environments.AdminGetSecurityModel(env)
                await environments.AdminSetSecurityModel(env, SecurityCapstonePlan.Build(current, catalog, Sp1AppBuilder.Concept, {
                    Owner: owner.AccountPrincipalId,
                    Reader: reader.PrincipalId,
                    ManualMember: manual.PrincipalId,
                    SyncedMember: synced.PrincipalId,
                }))

                // 3. Synced group membership (simulated IdP directory sync), then the effective team rosters.
                await new SyncedGroupClient(ownerApi).Inject(env, SecurityCapstonePlan.IdpGroup, [synced.PrincipalId])
                const manualRoster = await environments.AdminListTeamMembers(env, SecurityCapstonePlan.ManualTeamId)
                assert.ok(manualRoster.some(m => m.principalId === manual.PrincipalId && m.origin === TeamMemberOrigin.Manual), C.ManualMissing)
                const syncedRoster = await environments.AdminListTeamMembers(env, SecurityCapstonePlan.SyncedTeamId)
                assert.ok(syncedRoster.some(m => m.principalId === synced.PrincipalId && m.origin === TeamMemberOrigin.Synced), C.SyncedMissing)

                // 4. Admin CRUD as the owner; team-derived access and RBAC denial for everyone else.
                const ownerData = AppDataClient.FromTokenFile(handle.RuntimeWsUrl, owner.AccountTokenFile)
                const id = await ownerData.Create(env, Sp1AppBuilder.Concept, C.Fields())
                assert.ok(id.length > 0, C.OwnerCannotWrite)
                const manualData = AppDataClient.FromTokenFile(handle.RuntimeWsUrl, manual.TokenFile)
                assert.ok(C.Holds(await manualData.Read(env, C.ReadAll)), C.ManualCannotRead)
                const syncedData = AppDataClient.FromTokenFile(handle.RuntimeWsUrl, synced.TokenFile)
                assert.ok(C.Holds(await syncedData.Read(env, C.ReadAll)), C.SyncedCannotRead)
                await assert.rejects(syncedData.Create(env, Sp1AppBuilder.Concept, C.Fields()), AppDataDeniedError, C.SyncedWriteAllowed)
                const ungrantedData = AppDataClient.FromTokenFile(handle.RuntimeWsUrl, ungranted.TokenFile)
                await assert.rejects(ungrantedData.Read(env, C.ReadAll), AppDataDeniedError, C.UngrantedReadAllowed)
                await assert.rejects(ungrantedData.Create(env, Sp1AppBuilder.Concept, C.Fields()), AppDataDeniedError, C.UngrantedWriteAllowed)

                // 5. Connector credentials: set as the owner; only the non-secret status reads back.
                const connectors = new ConnectorSecretClient(ownerApi)
                assert.equal((await connectors.Status(env, C.ConnectorId)).configured, false, C.ConnectorBefore)
                await connectors.Set(env, C.ConnectorId, randomBytes(C.SecretBytes).toString(C.SecretEncoding))
                assert.equal((await connectors.Status(env, C.ConnectorId)).configured, true, C.ConnectorAfter)

                // 6. Role overrides survive a second-version deploy, and team access still holds.
                const before = (await environments.AdminGetSecurityModel(env))?.roleOverrides ?? []
                const outcome = await new UpgradeClient(deploy, environments).Upgrade(env, params, C.UpgradedVersion)
                assert.ok(before.some(o => o.concept === Sp1AppBuilder.Concept), C.NoConceptOverride)
                assert.ok(before.every(o => outcome.RoleOverrides.some(a => a.role === o.role && a.concept === o.concept && a.action === o.action && a.level === o.level)), C.OverrideLost)
                assert.ok(C.Holds(await manualData.Read(env, C.ReadAll)), C.UpgradeReadLost)

                // 7. A dev environment's creator (the owner) promotes its graph into the runtime environment.
                const graphs = new StackLoopGraphs(ownerApi)
                await environments.Create(C.DevEnvName, Template.DevBlank, EnvType.Development)
                try
                {
                    await C.RetryUntilReady(() => graphs.Create(C.DevEnvName, C.DevGraph, C.DevGraphDescription))
                    assert.equal((await graphs.Promote(C.DevEnvName, C.DevGraph, env)).targetEnv, env, C.PromoteWrongTarget)
                }
                finally
                {
                    await C.DeleteQuietly(environments, C.DevEnvName)
                }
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

    /** Retries a call that fails while the dev environment is still provisioning, until the readiness window closes; the last error is kept. */
    private static async RetryUntilReady(call: () => Promise<void>): Promise<void>
    {
        const C = SecurityCapstone
        const deadline = Date.now() + C.ReadyTimeoutMs
        let last: unknown
        while (Date.now() < deadline)
        {
            try
            {
                await call()
                return
            }
            catch (error)
            {
                last = error
                await new Promise(resolve => setTimeout(resolve, C.ReadyIntervalMs))
            }
        }
        throw new Error(C.DevNeverReady, { cause: last })
    }

    /** Teardown must not mask the assertion that is already failing. */
    private static async DeleteQuietly(environments: { Delete(name: string): Promise<boolean> }, name: string): Promise<void>
    {
        try
        {
            await environments.Delete(name)
        }
        catch
        {
            // best effort; the original error (if any) must survive
        }
    }

    private static Fields(): Record<string, unknown>
    {
        return { [Sp1AppBuilder.TitleField]: SecurityCapstone.RowTitle, [Sp1AppBuilder.PriorityField]: 1, [Sp1AppBuilder.DoneField]: false }
    }

    private static Holds(data: { rows: unknown[][] }): boolean
    {
        return JSON.stringify(data.rows).includes(SecurityCapstone.RowTitle)
    }
}

test(SecurityCapstone.Title, { skip: LiveGate.SkipUnlessKind(process.env), timeout: SecurityCapstone.TimeoutMs }, async () =>
{
    await SecurityCapstone.Run()
})
