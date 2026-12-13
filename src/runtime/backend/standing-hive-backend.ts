import { statSync } from 'node:fs'
import { Credentials } from '../client/credentials.js'
import { EnvironmentHandle } from '../client/environment-handle.js'
import type { BackendEnvironment, IBackendProvider } from './backend-provider.js'

/** The env-var names the standing backend is configured by; the secret is only ever a FILE path, never a value. */
export class StandingHiveEnv
{
    public static readonly EnvironmentName = 'E2E_STANDING_ENV_NAME'
    public static readonly ConsoleUrl = 'E2E_STANDING_CONSOLE_URL'
    public static readonly RealmIssuer = 'E2E_STANDING_REALM_ISSUER'
    public static readonly PlatformAddress = 'E2E_STANDING_PLATFORM_ADDRESS'
    public static readonly OwnerEmail = 'E2E_STANDING_OWNER_EMAIL'
    public static readonly PasswordFile = 'E2E_STANDING_PASSWORD_FILE'
    public static readonly CaFile = 'E2E_STANDING_CA_FILE'
    /** Optional: the deployed app's origin and the runtime WebSocket (the standing backend has no kube access to open a reach). */
    public static readonly AppUrl = 'E2E_STANDING_APP_URL'
    public static readonly RuntimeWsUrl = 'E2E_STANDING_RUNTIME_WS_URL'
}

/** Points at an existing hive (e.g. pragmatic-dev); credentials are file paths handed straight to `Credentials`. */
export class StandingHiveBackend implements IBackendProvider
{
    private static readonly DefaultEnvironmentName = 'e2e'
    private static readonly Unset = ''
    private static readonly MissingPrefix = 'standing backend: missing required env var '
    private static readonly NotAFilePrefix = 'standing backend: not a readable file: '

    public constructor(private readonly env: NodeJS.ProcessEnv, private readonly isFile: (path: string) => boolean = StandingHiveBackend.IsFile)
    {
    }

    public async Provision(): Promise<BackendEnvironment>
    {
        const E = StandingHiveEnv
        const passwordFile = this.RequireFile(E.PasswordFile)
        const caFile = this.RequireFile(E.CaFile)
        const name = this.env[E.EnvironmentName]?.trim() || StandingHiveBackend.DefaultEnvironmentName
        return {
            handle: new EnvironmentHandle(name, this.Require(E.ConsoleUrl), this.Require(E.RealmIssuer), this.Require(E.PlatformAddress), this.env[E.AppUrl]?.trim() ?? StandingHiveBackend.Unset, this.env[E.RuntimeWsUrl]?.trim() ?? StandingHiveBackend.Unset),
            creds: new Credentials(this.Require(E.OwnerEmail), passwordFile, caFile),
        }
    }

    /** Nothing to remove: the standing hive is never torn down, and this backend creates nothing. */
    public async Teardown(): Promise<void>
    {
    }

    private Require(name: string): string
    {
        const value = this.env[name]?.trim() ?? StandingHiveBackend.Unset
        if (value === StandingHiveBackend.Unset)
        {
            throw new Error(StandingHiveBackend.MissingPrefix + name)
        }
        return value
    }

    private RequireFile(name: string): string
    {
        const path = this.Require(name)
        if (!this.isFile(path))
        {
            throw new Error(StandingHiveBackend.NotAFilePrefix + name)
        }
        return path
    }

    private static IsFile(path: string): boolean
    {
        try
        {
            return statSync(path).isFile()
        }
        catch
        {
            return false
        }
    }
}
