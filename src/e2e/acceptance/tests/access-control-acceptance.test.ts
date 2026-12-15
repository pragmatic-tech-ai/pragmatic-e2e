import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ShareSubjectKind, TeamMemberOrigin } from '@pragmatic-tech-ai/pragmatic-protocol'
import { PrivilegeAction } from '@pragmatic-tech-ai/pragmatic-identity'
import { Evidence, EvidenceFilter } from '../../../journey/evidence.js'
import { EnvironmentSetupLeg } from '../../../journey/legs/environment-setup-leg.js'
import { NodeProcessRunner } from '../../../journey/live/process-runner.js'
import { AcceptanceComposition, type ComposedScenario } from '../../../runtime/backend/acceptance-composition.js'
import { BackendSelector } from '../../../runtime/backend/backend-select.js'
import { LiveGate } from '../../../runtime/backend/live-gate.js'
import { PlexusLegRunnerOptions } from '../../../runtime/client/plexus-leg-runner.js'
import { AccountKind } from '../../../runtime/server/account-minter.js'
import { AppDataClient, AppDataDeniedError } from '../../../runtime/server/app-data-client.js'
import { ConnectorSecretClient } from '../../../runtime/server/connector-secret-client.js'
import { ShareClient } from '../../../runtime/server/share-client.js'
import { DeployClient } from '../../../runtime/server/deploy-client.js'
import { StackLoopGraphs } from '../../../runtime/server/loop-environments.js'
import { SyncedGroupClient } from '../../../runtime/server/synced-group-client.js'
import { UpgradeClient } from '../../../runtime/server/upgrade-client.js'
import { EnvType, Template } from '../../../runtime/wire/wire-types.js'
import { AcceptanceAppBuilder } from '../acceptance-app-builder.js'
import { RicherFixtureAccessControlPlan } from '../richer-fixture-access-control-plan.js'
import { AccessControlAcceptancePlan } from '../access-control-acceptance-plan.js'
import { Sp1AppBuilder, type BuiltSp1App } from '../sp1-app-builder.js'

/**
 * Platform access-control acceptance (full tier-1 breadth), live (kind) only, gated by `LiveGate`.
 *
 * Provisions a runtime environment, deploys the generated sp1 bundle, then asserts through the owner's tenant API and the
 * runtime websocket: a security-change record for the deploy (`AdminListSecurityChanges`), a business-unit tree with a manual
 * team and a synced (injected IdP group) team whose Reader role drives access (`AdminSetSecurityModel`,
 * `AdminListTeamMembers`, `SyncedGroupClient`), admin CRUD plus RBAC denial for an ungranted principal (`AppDataClient`),
 * connector credential set and non-secret status (`ConnectorSecretClient`), role overrides surviving a second-version
 * deploy (`UpgradeClient`), and a dev-environment graph promoted into the runtime environment by the owner (`StackLoopGraphs`).
 *
 * The deployed app is the richer `AcceptanceAppBuilder` fixture (the sp1 task plus person with a secured salary, an owned
 * project and a reified assignment edge), shaped by `RicherFixtureAccessControlPlan`. It also asserts: a secured field the owner sees
 * and the reader does not (`Compensation` profile held by the owner only), a hidden edge (an edge is visible only when both
 * endpoints are, and the project is invisible to the reader), and per-row sharing (`ShareClient` share, then unshare, of the
 * owned project). A record the caller may not see is filtered out of a read rather than refused, so "denied" for a read is
 * asserted as "the marker is absent" (a thrown AppDataDeniedError counts as absent too).
 */
class AccessControlAcceptance
{
    public static readonly Title = 'platform access-control acceptance: tier-1 breadth (teams, synced groups, connector creds, upgrade survival)'
    public static readonly TimeoutMs = 45 * 60_000
    private static readonly EvidencePrefix = 'security-evidence-'
    private static readonly UpgradedVersion = '0.2.0'
    private static readonly ConnectorId = 'acceptance-connector'
    private static readonly DevEnvName = 'acceptance-dev'
    private static readonly DevGraph = 'acceptance-graph'
    private static readonly DevGraphDescription = 'access-control acceptance dev graph'
    private static readonly SecretBytes = 16
    private static readonly SecretEncoding = 'hex'
    private static readonly RowTitle = 'access-control acceptance row'
    private static readonly PersonName = 'acceptance person'
    private static readonly SalaryValue = 7654321
    private static readonly ProjectName = 'acceptance shared project'
    private static readonly EdgeRole = 'acceptance-edge-role'
    private static readonly ReadPersons = 'MATCH (n:person) RETURN n.name, n.salary'
    private static readonly ReadPersonNames = 'MATCH (n:person) RETURN n.name'
    private static readonly ReadEdges = 'MATCH (n:assignment) RETURN n.role'
    private static readonly ReadProjects = 'MATCH (n:project) RETURN n.name'
    private static readonly NonexistentPattern = /unknown|not exist|nonexistent|no such|not found|undefined/i
    private static readonly EdgeReaderBlindAfterShare = 'reader must see the edge once the project endpoint is shared'
    private static readonly EdgeStillVisible = 'reader must lose the edge once the project endpoint is unshared'
    private static readonly SalaryOwnerBlind = 'owner must see the secured salary'
    private static readonly SalaryReaderSees = 'reader must not see the secured salary'
    private static readonly PersonReaderBlind = 'reader must still read the unsecured person row'
    private static readonly EdgeOwnerBlind = 'owner must see the assignment edge'
    private static readonly EdgeReaderSees = 'reader must not see the edge while the project is hidden'
    private static readonly ProjectOwnerBlind = 'owner must see the project'
    private static readonly ProjectReaderSeesEarly = 'reader must not see an unshared project'
    private static readonly ProjectNotShared = 'reader must see the project after the owner shares it'
    private static readonly ProjectStillShared = 'reader must lose the project after the owner unshares it'
    private static readonly ShareNotListed = 'the share did not list the reader as a grantee'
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
    private static readonly BusinessUnitNotNested = 'the stored security model must hold the acceptance business unit nested under a root unit (two levels deep)'
    private static readonly MemberNotInUnit = 'the stored security model must place the team members in the nested business unit'
    private static readonly NoConceptOverride = 'the security model carries no role override for the deployed concept before the upgrade'

    public static async Run(): Promise<void>
    {
        const C = AccessControlAcceptance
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
            built = await AcceptanceAppBuilder.Build()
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
                await environments.AdminSetSecurityModel(env, RicherFixtureAccessControlPlan.Build(current, catalog, {
                    Owner: owner.AccountPrincipalId,
                    Reader: reader.PrincipalId,
                    ManualMember: manual.PrincipalId,
                    SyncedMember: synced.PrincipalId,
                }))

                const stored = await environments.AdminGetSecurityModel(env)
                const unit = stored?.businessUnits.find(u => u.id === AccessControlAcceptancePlan.ChildUnitId)
                assert.ok(unit?.parent !== undefined && stored?.businessUnits.some(u => u.id === unit.parent && u.parent === undefined), C.BusinessUnitNotNested)
                assert.ok([manual, synced].every(m => stored?.users.find(u => u.principalId === m.PrincipalId)?.businessUnitId === AccessControlAcceptancePlan.ChildUnitId), C.MemberNotInUnit)

                // 3. Synced group membership (simulated IdP directory sync), then the effective team rosters.
                await new SyncedGroupClient(ownerApi).Inject(env, AccessControlAcceptancePlan.IdpGroup, [synced.PrincipalId])
                const manualRoster = await environments.AdminListTeamMembers(env, AccessControlAcceptancePlan.ManualTeamId)
                assert.ok(manualRoster.some(m => m.principalId === manual.PrincipalId && m.origin === TeamMemberOrigin.Manual), C.ManualMissing)
                const syncedRoster = await environments.AdminListTeamMembers(env, AccessControlAcceptancePlan.SyncedTeamId)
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

                // 7. Secured field, hidden edge and per-row sharing against the richer fixture.
                const readerData = AppDataClient.FromTokenFile(handle.RuntimeWsUrl, reader.TokenFile)
                await C.AssertSecuredField(env, ownerData, readerData)
                const projectId = await C.AssertHiddenEdge(env, ownerData, readerData)
                await C.AssertSharing(env, ownerData, readerData, ShareClient.FromTokenFile(handle.RuntimeWsUrl, owner.AccountTokenFile), projectId, reader.PrincipalId)

                // 8. A dev environment's creator (the owner) promotes its graph into the runtime environment.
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

    /** The owner sees a person's secured salary; the reader sees the person but not the salary. */
    private static async AssertSecuredField(env: string, ownerData: AppDataClient, readerData: AppDataClient): Promise<void>
    {
        const C = AccessControlAcceptance
        const fields = { [AcceptanceAppBuilder.NameField]: C.PersonName, [AcceptanceAppBuilder.SalaryField]: C.SalaryValue }
        await ownerData.Create(env, AcceptanceAppBuilder.PersonConcept, fields)
        assert.ok(C.Mentions(await ownerData.Read(env, C.ReadPersons), String(C.SalaryValue)), C.SalaryOwnerBlind)
        assert.ok(C.Mentions(await readerData.Read(env, C.ReadPersonNames), C.PersonName), C.PersonReaderBlind)
        assert.ok(!(await C.Reveals(() => readerData.Read(env, C.ReadPersons), String(C.SalaryValue), true)), C.SalaryReaderSees)
    }

    /** The owner links a person to a project; the reader cannot see the edge (the project endpoint is hidden). Returns the project id. */
    private static async AssertHiddenEdge(env: string, ownerData: AppDataClient, readerData: AppDataClient): Promise<string>
    {
        const C = AccessControlAcceptance
        const personId = await ownerData.Create(env, AcceptanceAppBuilder.PersonConcept, { [AcceptanceAppBuilder.NameField]: C.PersonName })
        const projectId = await ownerData.Create(env, AcceptanceAppBuilder.ProjectConcept, { [AcceptanceAppBuilder.NameField]: C.ProjectName })
        await ownerData.Create(env, AcceptanceAppBuilder.AssignmentConcept, { [AcceptanceAppBuilder.FromField]: personId, [AcceptanceAppBuilder.ToField]: projectId, [AcceptanceAppBuilder.RoleField]: C.EdgeRole })
        assert.ok(C.Mentions(await ownerData.Read(env, C.ReadEdges), C.EdgeRole), C.EdgeOwnerBlind)
        assert.ok(!(await C.Reveals(() => readerData.Read(env, C.ReadEdges), C.EdgeRole, false)), C.EdgeReaderSees)
        return projectId
    }

    /** The reader cannot see the owned project until the owner shares that row; unsharing hides it again. */
    private static async AssertSharing(env: string, ownerData: AppDataClient, readerData: AppDataClient, shares: ShareClient, projectId: string, readerPrincipal: string): Promise<void>
    {
        const C = AccessControlAcceptance
        const subject = { kind: ShareSubjectKind.Principal, id: readerPrincipal }
        assert.ok(C.Mentions(await ownerData.Read(env, C.ReadProjects), C.ProjectName), C.ProjectOwnerBlind)
        assert.ok(!(await C.Reveals(() => readerData.Read(env, C.ReadProjects), C.ProjectName, false)), C.ProjectReaderSeesEarly)
        await shares.Share(env, AcceptanceAppBuilder.ProjectConcept, projectId, subject, [PrivilegeAction.Read])
        assert.ok((await shares.ListShares(env, AcceptanceAppBuilder.ProjectConcept, projectId)).grants.some(g => g.subject.id === readerPrincipal), C.ShareNotListed)
        assert.ok(await C.Reveals(() => readerData.Read(env, C.ReadProjects), C.ProjectName, false), C.ProjectNotShared)
        assert.ok(await C.Reveals(() => readerData.Read(env, C.ReadEdges), C.EdgeRole, false), C.EdgeReaderBlindAfterShare)
        await shares.Unshare(env, AcceptanceAppBuilder.ProjectConcept, projectId, subject)
        assert.ok(!(await C.Reveals(() => readerData.Read(env, C.ReadProjects), C.ProjectName, false)), C.ProjectStillShared)
        assert.ok(!(await C.Reveals(() => readerData.Read(env, C.ReadEdges), C.EdgeRole, false)), C.EdgeStillVisible)
    }

    /** True when the read yields the marker. A denial counts as not revealed; so does an unknown-property error when the field itself is secured (nonexistent to the caller). Every other error is rethrown. */
    private static async Reveals(read: () => Promise<{ rows: unknown[][] }>, marker: string, nonexistentField: boolean): Promise<boolean>
    {
        try
        {
            return AccessControlAcceptance.Mentions(await read(), marker)
        }
        catch (error)
        {
            const nonexistent = nonexistentField && error instanceof Error && AccessControlAcceptance.NonexistentPattern.test(error.message)
            if (error instanceof AppDataDeniedError || nonexistent)
            {
                return false
            }
            throw error
        }
    }

    private static Mentions(data: { rows: unknown[][] }, marker: string): boolean
    {
        return JSON.stringify(data.rows).includes(marker)
    }

    /** Retries a call that fails while the dev environment is still provisioning, until the readiness window closes; the last error is kept. */
    private static async RetryUntilReady(call: () => Promise<void>): Promise<void>
    {
        const C = AccessControlAcceptance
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
        return { [Sp1AppBuilder.TitleField]: AccessControlAcceptance.RowTitle, [Sp1AppBuilder.PriorityField]: 1, [Sp1AppBuilder.DoneField]: false }
    }

    private static Holds(data: { rows: unknown[][] }): boolean
    {
        return JSON.stringify(data.rows).includes(AccessControlAcceptance.RowTitle)
    }
}

test(AccessControlAcceptance.Title, { skip: LiveGate.SkipUnlessLive(process.env), timeout: AccessControlAcceptance.TimeoutMs }, async () =>
{
    await AccessControlAcceptance.Run()
})
