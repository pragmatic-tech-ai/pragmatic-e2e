import { readFileSync } from 'node:fs'
import { OperatorApiClient } from '../../runtime/server/operator-api-client.js'
import { ServerRuntime, type TenantOwnerCredentials } from '../../runtime/server/server-runtime.js'

/** The env-var names the black-box console suite is pointed at a running backend by; secrets are only ever FILE paths. */
export class ConsoleTargetEnv
{
    public static readonly PlatformUrl = 'E2E_CONSOLES_PLATFORM_URL'
    public static readonly OperatorEmail = 'E2E_CONSOLES_OPERATOR_EMAIL'
    public static readonly OperatorPasswordFile = 'E2E_CONSOLES_OPERATOR_PASSWORD_FILE'
    public static readonly TenantId = 'E2E_CONSOLES_TENANT_ID'
    public static readonly TenantUrl = 'E2E_CONSOLES_TENANT_URL'
    public static readonly OwnerEmail = 'E2E_CONSOLES_OWNER_EMAIL'
    public static readonly OwnerPasswordFile = 'E2E_CONSOLES_OWNER_PASSWORD_FILE'
    public static readonly OtherEmail = 'E2E_CONSOLES_OTHER_EMAIL'
    public static readonly OtherPasswordFile = 'E2E_CONSOLES_OTHER_PASSWORD_FILE'
    public static readonly OtherTenantUrl = 'E2E_CONSOLES_OTHER_TENANT_URL'
    /** A throwaway tenant the owner credentials sign in to; the suite deletes it. */
    public static readonly DisposableTenantId = 'E2E_CONSOLES_DISPOSABLE_TENANT_ID'
    public static readonly DisposableTenantUrl = 'E2E_CONSOLES_DISPOSABLE_TENANT_URL'
    /** The hive-initiated agent channel (`/agent/hives/<id>/...`) base URL, the hive it is bound to, and the file holding that hive's bearer. */
    public static readonly AgentChannelUrl = 'E2E_CONSOLES_AGENT_CHANNEL_URL'
    public static readonly RolloutHiveId = 'E2E_CONSOLES_ROLLOUT_HIVE_ID'
    public static readonly RolloutHiveTokenFile = 'E2E_CONSOLES_ROLLOUT_HIVE_TOKEN_FILE'
    /** A desktop bearer (a realm access token minted by a real desktop sign-in) for the owner of TenantId / of the disposable tenant, held in a FILE; and a running Development environment of TenantId the desktop relay may target. */
    public static readonly DesktopTokenFile = 'E2E_CONSOLES_DESKTOP_TOKEN_FILE'
    public static readonly DisposableDesktopTokenFile = 'E2E_CONSOLES_DISPOSABLE_DESKTOP_TOKEN_FILE'
    public static readonly DesktopRelayEnvironment = 'E2E_CONSOLES_DESKTOP_RELAY_ENVIRONMENT'
    /** A version already published to the platform's release channel, which the suite gates to TenantId and adopts. */
    public static readonly RolloutVersion = 'E2E_CONSOLES_ROLLOUT_VERSION'
}

/** Where the console suite finds its backend; read from the environment, never constructing a console in-process. */
export class ConsoleTarget
{
    private static readonly NotConfiguredPrefix = 'console e2e backend not configured; set '
    private static readonly Utf8 = 'utf8'
    private static readonly ListSeparator = ', '

    public constructor(private readonly env: NodeJS.ProcessEnv = process.env)
    {
    }

    /** The names of the required variables that are unset (empty when `names` are all present). */
    public Missing(names: readonly string[]): string[]
    {
        return names.filter(n => (this.env[n]?.trim() ?? '') === '')
    }

    /** A `test` skip reason, or false when every variable in `names` is set. */
    public SkipUnless(names: readonly string[]): string | false
    {
        const missing = this.Missing(names)
        return missing.length === 0 ? false : ConsoleTarget.NotConfiguredPrefix + missing.join(ConsoleTarget.ListSeparator)
    }

    public Value(name: string): string
    {
        return this.env[name]?.trim() ?? ''
    }

    /** The secret held in the FILE named by the variable. */
    public Secret(fileVar: string): string
    {
        return readFileSync(this.Value(fileVar), ConsoleTarget.Utf8).trim()
    }

    public Platform(): ServerRuntime
    {
        return new ServerRuntime(this.Value(ConsoleTargetEnv.PlatformUrl))
    }

    /** An operator-signed-in platform API. */
    public async Operator(): Promise<ReturnType<ServerRuntime['Operator']>>
    {
        const operator = this.Platform().Operator()
        await operator.Login(this.Value(ConsoleTargetEnv.OperatorEmail), this.Secret(ConsoleTargetEnv.OperatorPasswordFile))
        return operator
    }

    /** An operator-signed-in client that can also read non-object JSON answers (a list route answers an array). */
    public async OperatorJson(): Promise<OperatorApiClient>
    {
        const operator = new OperatorApiClient(this.Value(ConsoleTargetEnv.PlatformUrl))
        await operator.Login(this.Value(ConsoleTargetEnv.OperatorEmail), this.Secret(ConsoleTargetEnv.OperatorPasswordFile))
        return operator
    }

    /** A tenant console runtime whose owner is the given principal (signed in lazily on its first call). */
    public TenantRuntime(url: string, emailVar: string, passwordFileVar: string): { Runtime: ServerRuntime; Api: ReturnType<ServerRuntime['TenantOwner']> }
    {
        const runtime = new ServerRuntime(url)
        const credentials: TenantOwnerCredentials = { email: this.Value(emailVar), password: this.Secret(passwordFileVar) }
        return { Runtime: runtime, Api: runtime.TenantOwner(credentials) }
    }
}
