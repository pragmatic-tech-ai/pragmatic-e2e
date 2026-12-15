import { test } from 'node:test'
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
import { EnvType, Template } from '../../../runtime/wire/wire-types.js'

/**
 * SP0 acceptance: a remote app deploys to a runtime environment and a browser renders a live environment value.
 *
 * Live (kind) only: it provisions an environment through the server runtime, has Plexus author + publish + deploy the
 * hello app to it (deploy path a), then a signed-in browser reads the served app and asserts the value the environment
 * serves. Gated by `LiveGate` (E2E_LIVE=1, E2E_BACKEND=kind, PRAGMATIC_PLEXUS_REPO); skipped everywhere else.
 */
class Sp0Acceptance
{
    public static readonly Title = 'SP0 acceptance: a remote app deploys to a runtime environment and a browser renders a live environment value'
    public static readonly AppId = 'hello-app'
    public static readonly ExpectedValue = 'hello from the tenant'
    public static readonly EvidencePrefix = 'sp0-evidence-'

    public static async Run(): Promise<void>
    {
        const C = Sp0Acceptance
        let folder: string | undefined
        let composed: ComposedScenario | undefined
        try
        {
            folder = mkdtempSync(join(tmpdir(), C.EvidencePrefix))
            const plexus = new PlexusLegRunnerOptions(process.env[LiveGate.PlexusRepoVar] ?? '', new NodeProcessRunner(), new Evidence(folder, new EvidenceFilter([], [])))
            composed = await AcceptanceComposition.Compose(BackendSelector.SelectBackend(process.env), process.env, plexus)
            // The client runtime's leg runner drives the fixed `journey` environment name.
            const spec = { Name: EnvironmentSetupLeg.Environment, Template: Template.RuntimePostgres, Type: EnvType.Runtime }
            await composed.Scenario.Run(spec, async (session, provisioned) =>
            {
                session.AssertSignedIn()
                await session.AuthorAndDeploy(provisioned.Credentials, C.AppId, C.ExpectedValue)
                await session.ProveServedApp(provisioned.Credentials, C.AppId, C.ExpectedValue)
            })
        }
        finally
        {
            await composed?.Close()
            if (folder !== undefined)
            {
                rmSync(folder, { recursive: true, force: true })
            }
        }
    }
}

test(Sp0Acceptance.Title, { skip: LiveGate.SkipUnlessLive(process.env), timeout: 30 * 60_000 }, async () =>
{
    await Sp0Acceptance.Run()
})
