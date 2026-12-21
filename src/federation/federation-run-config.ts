import { ProcessActInvoker } from './act-invoker.js';

/** Raised when the federation environment is incomplete. Names variables only, never values. */
export class FederationConfigError extends Error
{
}

/** The hive-local environment variables that configure an act-driven federation run. */
export enum FederationEnvVar
{
    Console = 'PRAGMATIC_E2E_FEDERATION_CONSOLE',
    ClientId = 'PRAGMATIC_E2E_FEDERATION_CLIENT_ID',
    ParentIssuerBase = 'PRAGMATIC_E2E_FEDERATION_PARENT_ISSUER_BASE',
    TenantIdpAdminUrl = 'PRAGMATIC_E2E_FEDERATION_TENANT_IDP_ADMIN_URL',
    TenantIdpPublicIssuerBase = 'PRAGMATIC_E2E_FEDERATION_TENANT_IDP_PUBLIC_ISSUER_BASE',
    TenantIdpAdminToken = 'PRAGMATIC_E2E_FEDERATION_TENANT_IDP_ADMIN_TOKEN',
    TenantIdpCaFile = 'PRAGMATIC_E2E_FEDERATION_TENANT_IDP_CA_FILE',
    OperatorGroup = 'PRAGMATIC_E2E_FEDERATION_OPERATOR_GROUP',
    EmailDomain = 'PRAGMATIC_E2E_FEDERATION_EMAIL_DOMAIN',
    OwnerEmail = 'PRAGMATIC_E2E_FEDERATION_OWNER_EMAIL',
    RedirectUri = 'PRAGMATIC_E2E_FEDERATION_REDIRECT_URI',
    TimeoutSeconds = 'PRAGMATIC_E2E_FEDERATION_TIMEOUT_SECONDS',
    SkipProvision = 'PRAGMATIC_E2E_FEDERATION_SKIP_PROVISION',
    HiveId = 'PRAGMATIC_E2E_FEDERATION_HIVE_ID',
    HiveDisplayName = 'PRAGMATIC_E2E_FEDERATION_HIVE_DISPLAY_NAME',
    HiveCluster = 'PRAGMATIC_E2E_FEDERATION_HIVE_CLUSTER',
    HiveRegistry = 'PRAGMATIC_E2E_FEDERATION_HIVE_REGISTRY',
}

/** The hive coordinates `provision run` needs; supplied explicitly, never guessed. */
export interface FederationHive
{
    Id: string;
    DisplayName: string;
    Cluster: string;
    Registry: string;
}

/**
 * Everything an act-driven federation run reads from the environment. Tenant-derived and run-derived defaults
 * (operator group, owner email, redirect URI) are left undefined here and computed at provision time.
 */
export class FederationRunConfig
{
    private static readonly DefaultParentIssuerBase = 'https://login.pragmatic-tech.ai';
    private static readonly DefaultEmailDomain = 'e2e.pragmatic-tech.ai';

    private constructor(
        public readonly ClientId: string,
        public readonly ParentIssuerBase: string,
        public readonly TenantIdpAdminUrl: string,
        public readonly TenantIdpPublicIssuerBase: string,
        public readonly TenantIdpAdminToken: string,
        public readonly TenantIdpCaFile: string,
        public readonly EmailDomain: string,
        public readonly TimeoutSeconds: number,
        public readonly OperatorGroup: string | undefined,
        public readonly OwnerEmail: string | undefined,
        public readonly RedirectUri: string | undefined,
        /** The hive to provision, or undefined when the `provision run` step is skipped (the default). */
        public readonly ProvisionHive: FederationHive | undefined,
    )
    {
    }

    public static FromEnv(env: NodeJS.ProcessEnv): FederationRunConfig
    {
        const missing: string[] = [];
        const required = (name: FederationEnvVar): string =>
        {
            const value = FederationRunConfig.Optional(env, name);
            if (value === undefined)
            {
                missing.push(name);
            }
            return value ?? '';
        };
        const clientId = required(FederationEnvVar.ClientId);
        const adminUrl = required(FederationEnvVar.TenantIdpAdminUrl);
        const publicIssuerBase = required(FederationEnvVar.TenantIdpPublicIssuerBase);
        const adminToken = required(FederationEnvVar.TenantIdpAdminToken);
        const caFile = required(FederationEnvVar.TenantIdpCaFile);
        const skip = FederationRunConfig.Optional(env, FederationEnvVar.SkipProvision)?.toLowerCase();
        const hive = skip === 'false' || skip === '0'
            ? {
                Id: required(FederationEnvVar.HiveId),
                DisplayName: required(FederationEnvVar.HiveDisplayName),
                Cluster: required(FederationEnvVar.HiveCluster),
                Registry: required(FederationEnvVar.HiveRegistry),
            }
            : undefined;
        if (missing.length > 0)
        {
            throw new FederationConfigError(`federation run is missing environment variables: ${missing.join(', ')}`);
        }
        const timeout = Number(env[FederationEnvVar.TimeoutSeconds]);
        return new FederationRunConfig(
            clientId,
            FederationRunConfig.Optional(env, FederationEnvVar.ParentIssuerBase) ?? FederationRunConfig.DefaultParentIssuerBase,
            adminUrl,
            publicIssuerBase,
            adminToken,
            caFile,
            FederationRunConfig.Optional(env, FederationEnvVar.EmailDomain) ?? FederationRunConfig.DefaultEmailDomain,
            Number.isFinite(timeout) && timeout > 0 ? timeout : ProcessActInvoker.DefaultTimeoutSeconds,
            FederationRunConfig.Optional(env, FederationEnvVar.OperatorGroup),
            FederationRunConfig.Optional(env, FederationEnvVar.OwnerEmail),
            FederationRunConfig.Optional(env, FederationEnvVar.RedirectUri),
            hive,
        );
    }

    private static Optional(env: NodeJS.ProcessEnv, name: FederationEnvVar): string | undefined
    {
        const value = env[name]?.trim() ?? '';
        return value === '' ? undefined : value;
    }
}
