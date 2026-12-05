import { EngineInstallCommand } from './engine-install-command.js'

/**
 * The install command the platform rendered for a relayed-subdomain hive, as the cabinet shows it (pragmatic-platform-admin
 * `EngineInstallCommand.Relayed`): `helm install pragmatic-engine <chart> --version <release> --namespace pragmatic-system
 * --create-namespace --set level=connected --set hosted=false --set tenant.id=<tenant> --set console.host=<label>.hives...
 * --set console.address=relayed-hive-subdomain --set tls.mode=self-signed`. The journey installs it as rendered, as an
 * argument vector (never through a shell): the only flags it adds are helm's wait and the test-only staging ACME
 * directory, which the customer's own command never carries.
 */
export class RenderedEngineInstall
{
    private static readonly Whitespace = /\s+/
    private static readonly SafeToken = /^[A-Za-z0-9._:/=+@-]+$/
    private static readonly VersionPattern = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/
    private static readonly HelmVerb = 'helm'
    private static readonly InstallVerb = 'install'
    private static readonly VersionFlag = '--version'
    private static readonly NamespaceFlag = '--namespace'
    private static readonly CreateNamespaceFlag = '--create-namespace'
    private static readonly SetFlag = '--set'
    private static readonly WaitFlag = '--wait'
    private static readonly TimeoutFlag = '--timeout'
    private static readonly KubeContextFlag = '--kube-context'
    private static readonly WaitTimeout = '7m'
    private static readonly TenantSetting = 'tenant.id'
    private static readonly AcmeDirectorySetting = 'agent.acmeDirectory'
    private static readonly SettingSeparator = '='
    private static readonly NotTheCommand = 'the cabinet\'s install command does not name the engine chart and a version: '
    private static readonly OtherTenant = 'the cabinet\'s install command names another tenant than the run\'s: '
    private static readonly UnsafeToken = 'the cabinet\'s install command carries an unsafe token: '
    private static readonly UnknownToken = 'the cabinet\'s install command carries an unknown flag: '
    private static readonly OtherNamespace = 'the cabinet\'s install command names another namespace than the engine\'s: '
    private static readonly NoSetting = 'the cabinet\'s install command has no setting '
    private static readonly OtherSetting = 'the cabinet\'s install command sets another value than the run\'s for '
    private static readonly ExactSettings: ReadonlyMap<string, string | null> = new Map<string, string | null>([
        ['level', 'connected'], ['hosted', 'false'], [RenderedEngineInstall.TenantSetting, null], ['console.host', null],
        ['console.address', 'relayed-hive-subdomain'], ['tls.mode', 'self-signed'],
    ])
    private static readonly ExtraKey = "the cabinet's install command sets a key the relayed command does not: "
    private static readonly Twice = "the cabinet's install command sets twice: "
    private static readonly AcmeInCommand = 'the cabinet\'s install command names an ACME directory (only the test harness sets it)'

    private constructor(public readonly Version: string, private readonly settings: ReadonlyArray<readonly [string, string]>)
    {
    }

    /** From the command's full text (the wrapped lines joined); refuses anything but the engine chart's install flags. */
    public static Parse(command: string, expectedTenant: string): RenderedEngineInstall
    {
        const R = RenderedEngineInstall
        const tokens = command.trim().split(R.Whitespace).filter(token => token.length > 0)
        if (tokens[0] !== R.HelmVerb || tokens[1] !== R.InstallVerb || tokens[2] !== EngineInstallCommand.Release || tokens[3] !== EngineInstallCommand.Chart)
        {
            throw new Error(R.NotTheCommand + command.trim())
        }
        let version: string | undefined
        const settings: Array<readonly [string, string]> = []
        for (let i = 4; i < tokens.length; i++)
        {
            const token = tokens[i] as string
            if (!R.SafeToken.test(token))
            {
                throw new Error(R.UnsafeToken + token)
            }
            const value = tokens[i + 1]
            if (token === R.VersionFlag && value !== undefined && R.VersionPattern.test(value))
            {
                version = value
                i++
            }
            else if (token === R.NamespaceFlag && value !== undefined)
            {
                if (value !== EngineInstallCommand.Namespace)
                {
                    throw new Error(R.OtherNamespace + value)
                }
                i++
            }
            else if (token === R.CreateNamespaceFlag)
            {
                continue
            }
            else if (token === R.SetFlag && value !== undefined && value.includes(R.SettingSeparator) && R.SafeToken.test(value))
            {
                const at = value.indexOf(R.SettingSeparator)
                settings.push([value.slice(0, at), value.slice(at + 1)])
                i++
            }
            else
            {
                throw new Error(R.UnknownToken + token)
            }
        }
        if (version === undefined)
        {
            throw new Error(R.NotTheCommand + command.trim())
        }
        const tenant = settings.find(([name]) => name === R.TenantSetting)?.[1]
        if (tenant !== expectedTenant)
        {
            throw new Error(R.OtherTenant + (tenant ?? command.trim()))
        }
        if (settings.some(([name]) => name === R.AcmeDirectorySetting))
        {
            throw new Error(R.AcmeInCommand)
        }
        const install = new RenderedEngineInstall(version, settings)
        install.RequireExactSettings()
        return install
    }

    /** The relayed command sets exactly these keys, each once, to these values (null: any value the caller then checks). */
    private RequireExactSettings(): void
    {
        const R = RenderedEngineInstall
        for (const [name] of this.settings)
        {
            if (!R.ExactSettings.has(name))
            {
                throw new Error(R.ExtraKey + name)
            }
            if (this.settings.filter(([other]) => other === name).length > 1)
            {
                throw new Error(R.Twice + name)
            }
        }
        for (const [name, expected] of R.ExactSettings)
        {
            if (expected === null)
            {
                if (this.Setting(name) === undefined)
                {
                    throw new Error(R.NoSetting + name)
                }
            }
            else
            {
                this.Require(name, expected)
            }
        }
    }

    /** The value the command sets for `name` (the last one, as helm applies it), or undefined. */
    public Setting(name: string): string | undefined
    {
        return this.settings.filter(([setting]) => setting === name).at(-1)?.[1]
    }

    /** Throws unless the command sets `name` to `expected`: the cabinet rendered what the proof is about to rely on. */
    public Require(name: string, expected: string): void
    {
        const R = RenderedEngineInstall
        const actual = this.Setting(name)
        if (actual === undefined)
        {
            throw new Error(R.NoSetting + name)
        }
        if (actual !== expected)
        {
            throw new Error(R.OtherSetting + name + R.SettingSeparator + actual)
        }
    }

    /** helm's argument vector: the command as rendered, then the test-only staging ACME directory and helm's wait. */
    public Argv(kubeContext: string, acmeDirectory: string): string[]
    {
        const R = RenderedEngineInstall
        return [
            R.KubeContextFlag, kubeContext, R.InstallVerb, EngineInstallCommand.Release, EngineInstallCommand.Chart, R.VersionFlag, this.Version,
            R.NamespaceFlag, EngineInstallCommand.Namespace, R.CreateNamespaceFlag,
            ...this.settings.flatMap(([name, value]) => [R.SetFlag, name + R.SettingSeparator + value]),
            R.SetFlag, R.AcmeDirectorySetting + R.SettingSeparator + acmeDirectory,
            R.WaitFlag, R.TimeoutFlag, R.WaitTimeout,
        ]
    }
}
