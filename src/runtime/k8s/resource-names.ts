/**
 * E2E-owned mirror of the tenant plane's per-environment Kubernetes resource naming
 * (K8sManifestBuilder.NamespaceOf / ServerDeploymentOf / DatabaseOf, EnvironmentWorkloadFactory.ServerPort).
 * Kept local so the harness does not depend on the tenant-plane package.
 */
export class ResourceNames
{
    public static readonly ServerPort = 8080

    private static readonly EnvNamespacePrefix = 'pragmatic-env-'
    private static readonly ServerSuffix = 'server'
    private static readonly DatabaseSuffix = 'postgres'
    private static readonly NameSeparator = '-'

    public static NamespaceOf(environmentName: string): string
    {
        return ResourceNames.EnvNamespacePrefix + environmentName
    }

    public static ServerDeploymentOf(environmentName: string): string
    {
        return ResourceNames.NamespaceOf(environmentName) + ResourceNames.NameSeparator + ResourceNames.ServerSuffix
    }

    public static DatabaseOf(environmentName: string): string
    {
        return ResourceNames.NamespaceOf(environmentName) + ResourceNames.NameSeparator + ResourceNames.DatabaseSuffix
    }
}
