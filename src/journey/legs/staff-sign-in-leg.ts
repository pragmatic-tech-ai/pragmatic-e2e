import { EngineConsolePage } from '../drivers/engine-console-page.js'
import type { IJourneyBrowser } from '../drivers/journey-browser.js'
import type { IJourneyPage } from '../drivers/journey-page.js'
import { TenantConsoleApi } from '../drivers/tenant-console-api.js'
import { TenantConsolePage } from '../drivers/tenant-console-page.js'
import type { Evidence } from '../evidence.js'
import type { JourneyContext } from '../journey-context.js'
import { JourneyDependency } from '../journey-dependency.js'
import type { IJourneyLeg } from '../journey-leg.js'
import type { IConsoleTrust } from '../live/console-trust.js'
import { OwnerSignIn, type IEngineClusterSource } from '../live/engine-secrets.js'
import { WaitObservation, type Waiter } from '../waiter.js'
import { ConsoleSession } from './console-session.js'
import { JourneyKeys, JourneyLegName, JourneyState } from './journey-keys.js'

/**
 * Leg 7 (the staff sign-in slot, kept under its name for now): the Owner, signed in to the customer's engine console with
 * the engine's initial sign-in, creates the Development environment `journey` through the tenant-api (template `dev-blank`,
 * type `development`: the type the desktop relay's contribute action requires) and waits until it is running, then creates the graph `journey-graph` in it (unless it exists). Plexus, signed
 * in as the same Owner, later contributes a graph to it; no per-environment staff account is made, since the maker deploying
 * is the Owner. The environment's name is recorded before it is created, so the clean of a killed run names it. Clean has
 * nothing to undo: the environment is torn down with the hive (the hive legs' Clean deletes the cluster or leaves the hive).
 */
export class StaffSignInLeg implements IJourneyLeg
{
    public readonly Name = JourneyLegName.StaffSignIn
    public readonly Dependencies: readonly JourneyDependency[]
    /** Above its waits' sum: the sign-in (2 min) and the environment (10 min). */
    public readonly DeadlineMs = 30 * 60_000
    public static readonly Environment = 'journey'
    private static readonly GraphName = 'journey-graph'
    private static readonly GraphCreated = 'created the graph in the environment (Plexus contributes packages to it): '
    private static readonly GraphResumed = 'resumed: the graph already exists: '
    private static readonly OwnerSignedIn = 'the Owner signed in to the engine console with the engine\'s initial sign-in'
    private static readonly EnvironmentCreated = 'created the Development environment (the Owner creates it through the tenant-api; Plexus contributes to it): '
    private static readonly EnvironmentResumed = 'resumed: the environment is already listed: '
    private static readonly EnvironmentRunning = 'the Development environment runs: '
    private static readonly EnvironmentCondition = 'the environment is running: '
    private static readonly NothingToUndo = 'nothing to undo: the environment is torn down with the hive'
    private static readonly Listed = 'listed, not running yet'
    private static readonly DiagnosticUrl = 'console step failed; landing url: '
    private static readonly DiagnosticBody = 'console step failed; landing body text: '

    private readonly api = new TenantConsoleApi()

    public constructor(
        private readonly browser: IJourneyBrowser,
        private readonly clusters: IEngineClusterSource,
        private readonly trust: IConsoleTrust,
        private readonly waiter: Waiter,
        private readonly evidence: Evidence,
        hiveDependency: JourneyDependency)
    {
        this.Dependencies = [JourneyDependency.EntitlementDelivery, hiveDependency, JourneyDependency.TenantRealm]
    }

    public async Run(context: JourneyContext): Promise<void>
    {
        const L = StaffSignInLeg
        const session = this.Session(context)
        const owner = await this.browser.ConsolePage(await session.Pins(), session.ResolverRules())
        const engine = session.Engine()
        await this.SignInWithDiagnostics(engine, owner, () => this.clusters.For(context).Owner())
        this.evidence.Step(this.Name, L.OwnerSignedIn)
        // Recorded before it is created, so a killed run's clean names it.
        context.Set(JourneyKeys.Environment, L.Environment)
        const resumed = await this.OnConsole(owner, () => this.api.EnvironmentExists(owner, L.Environment))
        if (!resumed)
        {
            await this.OnConsole(owner, () => this.api.CreateEnvironment(owner, L.Environment))
        }
        this.evidence.Step(this.Name, (resumed ? L.EnvironmentResumed : L.EnvironmentCreated) + L.Environment)
        await this.OnConsole(owner, () => this.waiter.Until(L.EnvironmentCondition + L.Environment, async () =>
            await this.api.EnvironmentRunning(owner, L.Environment) ? WaitObservation.Met(true, L.Environment) : WaitObservation.NotYet<boolean>(L.Listed), TenantConsolePage.EnvironmentBudgetMs))
        context.Set(JourneyKeys.EnvironmentState, JourneyState.EnvironmentReady)
        this.evidence.Step(this.Name, L.EnvironmentRunning + L.Environment)
        const graphResumed = await this.OnConsole(owner, () => this.api.GraphExists(owner, L.Environment, L.GraphName))
        if (!graphResumed)
        {
            await this.OnConsole(owner, () => this.api.CreateGraph(owner, L.Environment, L.GraphName))
        }
        this.evidence.Step(this.Name, (graphResumed ? L.GraphResumed : L.GraphCreated) + L.GraphName)
    }

    public async Clean(_context: JourneyContext): Promise<void>
    {
        this.evidence.Step(this.Name, StaffSignInLeg.NothingToUndo)
    }

    private Session(context: JourneyContext): ConsoleSession
    {
        return new ConsoleSession(context, this.trust, this.clusters, this.waiter)
    }

    /** Signs in through the diagnostic wrapper, so a stuck sign-in records the real landing. */
    private async SignInWithDiagnostics(engine: EngineConsolePage, page: IJourneyPage, owner: () => Promise<OwnerSignIn | undefined>): Promise<void>
    {
        await this.OnConsole(page, () => engine.SignIn(page, owner))
    }

    /** Runs a console step on `page`; on a failure records the page's real landing, then rethrows so the leg still fails. */
    private async OnConsole<T>(page: IJourneyPage, step: () => Promise<T>): Promise<T>
    {
        try
        {
            return await step()
        }
        catch (error)
        {
            await this.Diagnose(page)
            throw error
        }
    }

    /** Records a stuck page's real landing: its url, its visible body text and (when the host is allow-listed) a screenshot. */
    private async Diagnose(page: IJourneyPage): Promise<void>
    {
        this.evidence.Step(this.Name, StaffSignInLeg.DiagnosticUrl + page.Url())
        this.evidence.Step(this.Name, StaffSignInLeg.DiagnosticBody + await page.BodyText())
        await this.evidence.FailureScreenshot(this.Name, page.ScreenshotPage())
    }
}
