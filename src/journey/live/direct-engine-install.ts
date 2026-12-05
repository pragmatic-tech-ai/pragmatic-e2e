import { EngineInstallCommand } from './engine-install-command.js'

/**
 * The install of a direct `hive-subdomain` hive. The cabinet offers no direct-subdomain option (by design), so the
 * journey takes the chart version and tenant from the cabinet's own-domain command (EngineInstallCommand.Parse) and
 * fills the direct values itself, as an argument vector (never a shell): `level=connected`, `hosted=false`,
 * `tenant.id`, `console.host=<label>.hives...`, `console.address=hive-subdomain`, `tls.mode=self-signed`, and the
 * test-only staging ACME directory (a production-ACME certificate would spend the rate limit).
 */
export class DirectEngineInstall
{
    private static readonly KubeContextFlag = '--kube-context'
    private static readonly InstallVerb = 'install'
    private static readonly VersionFlag = '--version'
    private static readonly NamespaceFlag = '--namespace'
    private static readonly CreateNamespaceFlag = '--create-namespace'
    private static readonly SetFlag = '--set'
    private static readonly WaitFlag = '--wait'
    private static readonly TimeoutFlag = '--timeout'
    private static readonly WaitTimeout = '7m'
    private static readonly Settings: ReadonlyArray<readonly [string, string]> = [['level', 'connected'], ['hosted', 'false']]
    private static readonly TenantSetting = 'tenant.id='
    private static readonly ConsoleHostSetting = 'console.host='
    private static readonly ConsoleAddressSetting = 'console.address=hive-subdomain'
    private static readonly SelfSignedSetting = 'tls.mode=self-signed'
    private static readonly AcmeDirectorySetting = 'agent.acmeDirectory='
    private static readonly Pair = '='

    public static Argv(command: EngineInstallCommand, consoleHost: string, kubeContext: string, acmeDirectory: string): string[]
    {
        const D = DirectEngineInstall
        return [
            D.KubeContextFlag, kubeContext, D.InstallVerb, EngineInstallCommand.Release, EngineInstallCommand.Chart, D.VersionFlag, command.Version,
            D.NamespaceFlag, EngineInstallCommand.Namespace, D.CreateNamespaceFlag,
            ...D.Settings.flatMap(([name, value]) => [D.SetFlag, name + D.Pair + value]),
            D.SetFlag, D.TenantSetting + command.Tenant,
            D.SetFlag, D.ConsoleHostSetting + consoleHost,
            D.SetFlag, D.ConsoleAddressSetting,
            D.SetFlag, D.SelfSignedSetting,
            D.SetFlag, D.AcmeDirectorySetting + acmeDirectory,
            D.WaitFlag, D.TimeoutFlag, D.WaitTimeout,
        ]
    }
}
