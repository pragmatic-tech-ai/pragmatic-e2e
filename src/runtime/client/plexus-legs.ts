import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { ProcessOptions, type IProcessExecutor } from '../../journey/live/process-runner.js'
import { AuthorDeployRequest, ServedAppProofRequest, type IPlexusSurface } from './plexus-session.js'

/** Authors the trivial app in Plexus and publishes/deploys it to the provisioned environment (deploy path a). */
export class AuthorDeployLeg
{
    /** Plexus's own spec for this leg (apps/plexus/e2e/acceptance/author-deploy.spec.ts): the spec authors and publishes through the real app. */
    private static readonly AppFolder = 'apps/plexus'
    private static readonly Program = 'xvfb-run'
    private static readonly SpecArgv: readonly string[] = ['-a', '--server-args=-screen 0 1920x1080x24', 'npx', 'playwright', 'test', 'e2e/acceptance/author-deploy', '--reporter=line']
    private static readonly SpecTimeoutMs = 14 * 60_000
    private static readonly TailChars = 4000
    private static readonly Utf8 = 'utf8'
    private static readonly Newlines = /[\r\n]+$/
    private static readonly Blank = ''
    private static readonly Redacted = '[redacted]'
    private static readonly HttpsProtocol = 'https:'
    private static readonly HttpsPort = '443'
    private static readonly HttpPort = '80'
    private static readonly FlagOn = '1'
    private static readonly SignInRealm = 'realm'
    private static readonly IdpLoginBrowser = 'browser'
    private static readonly MapPrefix = 'MAP '
    private static readonly MapSeparator = ','
    private static readonly Loopback = '127.0.0.1'
    private static readonly HostTargetSpace = ' '
    private static readonly PortColon = ':'
    private static readonly HostSeparator = '.'
    private static readonly EnvJourneyFlag = 'SP_JOURNEY_E2E'
    private static readonly EnvSignIn = 'PLEXUS_E2E_SIGN_IN'
    private static readonly EnvPlatformAddress = 'PLEXUS_E2E_PLATFORM_ADDRESS'
    private static readonly EnvOwnerEmail = 'PLEXUS_E2E_OWNER_EMAIL'
    private static readonly EnvOwnerPasswordFile = 'PLEXUS_E2E_OWNER_PASSWORD_FILE'
    private static readonly EnvDesktopCaFile = 'PLEXUS_E2E_DESKTOP_CA_FILE'
    private static readonly EnvIdpCaFile = 'PLEXUS_E2E_IDP_CA_FILE'
    private static readonly EnvIdpLogin = 'PLEXUS_E2E_IDP_LOGIN'
    private static readonly EnvIdpResolverRules = 'PLEXUS_E2E_IDP_RESOLVER_RULES'
    private static readonly EnvIdpInsecureTls = 'PLEXUS_E2E_IDP_INSECURE_TLS'
    private static readonly EnvRealmIssuer = 'PLEXUS_E2E_REALM_ISSUER'
    private static readonly EnvEnvironment = 'PLEXUS_JOURNEY_ENVIRONMENT'
    private static readonly EnvConsoleAddress = 'PLEXUS_JOURNEY_CONSOLE_ADDRESS'
    private static readonly EnvAppId = 'PLEXUS_ACCEPTANCE_APP_ID'
    private static readonly EnvExpectedText = 'PLEXUS_ACCEPTANCE_EXPECTED_TEXT'
    private static readonly EnvAppUrl = 'PLEXUS_ACCEPTANCE_APP_URL'
    private static readonly EnvRuntimeWsUrl = 'PLEXUS_ACCEPTANCE_RUNTIME_WS_URL'
    private static readonly EnvEnvironmentId = 'PLEXUS_ACCEPTANCE_ENVIRONMENT_ID'
    private static readonly RepoMissing = 'the Plexus repository is not configured (PRAGMATIC_PLEXUS_REPO)'
    private static readonly SpecFailed = 'the Plexus author-and-deploy spec failed with code '
    private static readonly OutputTail = '; output tail: '

    public constructor(private readonly plexusRepo: string | undefined, private readonly executor: IProcessExecutor)
    {
    }

    public async Run(request: AuthorDeployRequest): Promise<void>
    {
        const L = AuthorDeployLeg
        if (this.plexusRepo === undefined || this.plexusRepo.length === 0)
        {
            throw new Error(L.RepoMissing)
        }
        const env = request.Environment
        const creds = request.Credentials
        const password = readFileSync(creds.PasswordFile, L.Utf8).replace(L.Newlines, L.Blank)
        const consoleUrl = new URL(env.ConsoleUrl)
        const consolePort = consoleUrl.port.length > 0 ? consoleUrl.port : (consoleUrl.protocol === L.HttpsProtocol ? L.HttpsPort : L.HttpPort)
        const target = L.Loopback + L.PortColon + consolePort
        const resolverRules = [env.ConsoleHost, env.IdpHost, env.Name + L.HostSeparator + env.ConsoleHost].map(host => L.MapPrefix + host + L.HostTargetSpace + target).join(L.MapSeparator)
        const environment = {
            ...process.env,
            [L.EnvJourneyFlag]: L.FlagOn,
            [L.EnvSignIn]: L.SignInRealm,
            [L.EnvPlatformAddress]: env.PlatformAddress,
            [L.EnvOwnerEmail]: creds.OwnerEmail,
            [L.EnvOwnerPasswordFile]: creds.PasswordFile,
            [L.EnvDesktopCaFile]: creds.CaFile,
            [L.EnvIdpCaFile]: creds.CaFile,
            [L.EnvIdpLogin]: L.IdpLoginBrowser,
            [L.EnvIdpResolverRules]: resolverRules,
            [L.EnvIdpInsecureTls]: L.FlagOn,
            [L.EnvRealmIssuer]: env.RealmIssuer,
            [L.EnvEnvironment]: env.Name,
            [L.EnvConsoleAddress]: env.ConsoleUrl,
            [L.EnvAppId]: request.AppId,
            [L.EnvExpectedText]: request.ExpectedText,
            [L.EnvAppUrl]: env.AppUrl,
            [L.EnvRuntimeWsUrl]: env.RuntimeWsUrl,
            [L.EnvEnvironmentId]: env.EnvironmentId,
        }
        const result = await this.executor.Execute(L.Program, L.SpecArgv, new ProcessOptions(join(this.plexusRepo, L.AppFolder), environment), L.SpecTimeoutMs)
        if (!result.Ok)
        {
            const output = result.Stdout + result.Stderr
            const tail = (password.length > 0 ? output.split(password).join(L.Redacted) : output).slice(-L.TailChars)
            throw new Error(L.SpecFailed + String(result.Code) + L.OutputTail + tail)
        }
    }
}

/** Where a signed-in browser reads the served app: the app origin, the environment id, the app id, and the account to sign in as. */
export class ServedAppTarget
{
    public constructor(
        public readonly AppOrigin: string,
        public readonly EnvironmentId: string,
        public readonly AppId: string,
        public readonly Email: string,
        public readonly Password: string)
    {
    }
}

/** A browser that signs in at the served app and answers the page text once the expected text rendered (or what it saw at the deadline). */
export interface IServedAppBrowser
{
    RenderedText(target: ServedAppTarget, expectedText: string): Promise<string>
}

/** Chromium (headless) signing in through the environment server's `/auth/browser-login` cookie route, the live-loop's path. */
export class PlaywrightServedAppBrowser implements IServedAppBrowser
{
    private static readonly BrowserLoginPath = '/auth/browser-login?environment='
    private static readonly AppPathPrefix = '/app/'
    private static readonly PathSep = '/'
    private static readonly EmailKey = 'email'
    private static readonly PasswordKey = 'password'
    private static readonly BodySelector = 'body'
    private static readonly VisibleState = 'visible'
    private static readonly RenderTimeoutMs = 60_000
    private static readonly LoginFailedPrefix = 'browser login at the served app failed with HTTP '

    public async RenderedText(target: ServedAppTarget, expectedText: string): Promise<string>
    {
        const C = PlaywrightServedAppBrowser
        const browser = await chromium.launch()
        try
        {
            const context = await browser.newContext()
            const login = await context.request.post(target.AppOrigin + C.BrowserLoginPath + encodeURIComponent(target.EnvironmentId), { data: { [C.EmailKey]: target.Email, [C.PasswordKey]: target.Password } })
            if (!login.ok())
            {
                throw new Error(C.LoginFailedPrefix + String(login.status()))
            }
            const page = await context.newPage()
            await page.goto(target.AppOrigin + C.AppPathPrefix + target.EnvironmentId + C.PathSep + target.AppId + C.PathSep)
            try
            {
                await page.getByText(expectedText, { exact: false }).first().waitFor({ state: C.VisibleState, timeout: C.RenderTimeoutMs })
            }
            catch
            {
                // fall through: the leg reports what the page did show
            }
            return await page.innerText(C.BodySelector)
        }
        finally
        {
            await browser.close()
        }
    }
}

/** The served-app browser proof: a signed-in browser at the environment's app url renders the expected live value. */
export class ServedAppProofLeg
{
    private static readonly Utf8 = 'utf8'
    private static readonly Newlines = /[\r\n]+$/
    private static readonly Blank = ''
    private static readonly NotRendered = 'the served app did not render the expected text: '
    private static readonly Missing = '; the page showed (first chars): '
    private static readonly PreviewChars = 300

    public constructor(private readonly browser: IServedAppBrowser)
    {
    }

    public async Run(request: ServedAppProofRequest): Promise<void>
    {
        const L = ServedAppProofLeg
        const creds = request.Credentials
        const password = readFileSync(creds.AccountPasswordFile, L.Utf8).replace(L.Newlines, L.Blank)
        const target = new ServedAppTarget(request.Environment.AppUrl, request.Environment.EnvironmentId, request.AppId, creds.AccountEmail, password)
        const text = await this.browser.RenderedText(target, request.ExpectedText)
        if (!text.includes(request.ExpectedText))
        {
            throw new Error(L.NotRendered + request.ExpectedText + L.Missing + (password.length > 0 ? text.split(password).join(L.Blank) : text).slice(0, L.PreviewChars))
        }
    }
}

/** The client runtime's post-sign-in surface over the two real legs; opening a solution or graph is not driven here. */
export class LegDrivenSurface implements IPlexusSurface
{
    private static readonly NotDriven = 'this surface drives only AuthorAndDeploy and ProveServedApp, not: '
    private static readonly OpenSolutionAction = 'OpenSolution '
    private static readonly OpenGraphAction = 'OpenGraph'

    public constructor(private readonly authorDeploy: AuthorDeployLeg, private readonly proof: ServedAppProofLeg)
    {
    }

    public async OpenSolution(name: string): Promise<void>
    {
        throw new Error(LegDrivenSurface.NotDriven + LegDrivenSurface.OpenSolutionAction + name)
    }

    public async OpenGraph(): Promise<void>
    {
        throw new Error(LegDrivenSurface.NotDriven + LegDrivenSurface.OpenGraphAction)
    }

    public async AuthorAndDeploy(request: AuthorDeployRequest): Promise<void>
    {
        await this.authorDeploy.Run(request)
    }

    public async ProveServedApp(request: ServedAppProofRequest): Promise<void>
    {
        await this.proof.Run(request)
    }
}
