import { ActInvoker, ProcessActInvoker } from '../federation/act-invoker.js';
import { EnvironmentProvisioner, EnvironmentPurpose } from './environment-provisioner.js';
import { GraphProvisioner } from './graph-provisioner.js';
import { ResolvedTarget } from '../targets/resolved-target.js';
import { RunLogger } from '../logging/run-logger.js';
import { ClientCredentials, Credentials, RealmEndpoint } from '../identity/oidc-login-client.js';

/** The disposable environment + graph a autonomous e2e journey run provisions, plus the local owner it seeds/reads the graph as. */
export interface JourneyPlan
{
    Tenant: string;
    Environment: string;
    GraphName: string;
    /** The solution id the seed packages are contributed under. */
    SolutionId: string;
    /** The environment's protocol WebSocket URL the graph client seeds + reads over. */
    GraphWsUrl: string;
    TenantRealm: RealmEndpoint;
    LoginClient: ClientCredentials;
    /** The tenant's local break-glass owner — the identity authorised to contribute to and read the graph. */
    Owner: Credentials;
}

/** Provisions and tears down the disposable tenant + environment + graph a autonomous e2e journey run needs. */
export interface IJourneyProvisioner
{
    Provision(target: ResolvedTarget, runId: string, log: RunLogger): Promise<JourneyPlan>;
    Teardown(log: RunLogger): Promise<void>;
}

/** Raised when a autonomous e2e journey provisioning action fails; the suite surfaces it as a Setup error (fail-closed). */
export class JourneyProvisionError extends Error
{
}

/**
 * Fail-closed default: a autonomous e2e journey run with no provisioning console configured refuses in Setup rather than acting on
 * a real environment with an unconfigured plan. Mirrors `UnavailableFederationProvisioner`.
 */
export class UnavailableJourneyProvisioner implements IJourneyProvisioner
{
    private static readonly Message = 'autonomous e2e journey provisioner is not configured (set PRAGMATIC_E2E_JOURNEY_CONSOLE)';

    public Provision(): Promise<JourneyPlan>
    {
        return Promise.reject(new JourneyProvisionError(UnavailableJourneyProvisioner.Message));
    }

    public Teardown(): Promise<void>
    {
        return Promise.resolve();
    }
}

/** The autonomous e2e journey run's live configuration — the parts that only the hive deployment can supply. */
export interface JourneyRunConfig
{
    /** The pragmatic-act console the governed actions are invoked through. */
    Console: string;
    /** The ledger client the disposable tenant is owned by. */
    ClientId: string;
    /**
     * The tenant realm's public issuer-base TEMPLATE (for the owner login). The tenant IdP is served at a
     * placement-assigned host, so Provision keeps only this template's scheme, path and zone (its host minus the
     * first DNS label) and rebuilds the host as `<servingLabel>-idp.<zone>` from the placement serving label.
     */
    TenantIdpPublicIssuerBase: string;
    /** The owner email domain for the disposable tenant. */
    EmailDomain: string;
    TimeoutSeconds: number;
}

enum JourneyEnvVar
{
    Console = 'PRAGMATIC_E2E_JOURNEY_CONSOLE',
    ClientId = 'PRAGMATIC_E2E_JOURNEY_CLIENT_ID',
    PublicIssuerBase = 'PRAGMATIC_E2E_JOURNEY_PUBLIC_ISSUER_BASE',
    EmailDomain = 'PRAGMATIC_E2E_JOURNEY_EMAIL_DOMAIN',
    TimeoutSeconds = 'PRAGMATIC_E2E_JOURNEY_TIMEOUT_SECONDS',
}

enum Area
{
    Tenant = 'tenant',
    Hive = 'hive',
    TenantRealm = 'tenant-realm',
    Placement = 'placement',
}

enum Verb
{
    Create = 'create',
    Delete = 'delete',
    RegisterLoginClient = 'register-login-client',
    ResetOwnerPassword = 'reset-owner-password',
    Request = 'request',
}

/** What Provision created so far, so Teardown undoes exactly that (tenant delete cascades its env, graph and hive). */
interface Created
{
    TenantId?: string;
}

/**
 * Drives the autonomous e2e journey provisioning through governed, tenant-keyed actions on a disposable (temporary + teardown)
 * tenant, so it runs fully autonomously. It creates the tenant, an environment and a graph, registers a login client
 * and resets the owner password (so the suite can sign in locally and seed/read the graph over the protocol plane),
 * and returns the plan. Teardown deletes the tenant, which cascades its environment, graph and hive.
 *
 * Live finalisation (hive): the exact `GraphWsUrl` environment addressing and the owner realm are deployment facts
 * supplied through the target profile and {@link JourneyRunConfig}; the seed fixture packages are supplied by the
 * suite. The governed-action vocabulary mirrors the merged ActFederationProvisioner.
 */
export class ActJourneyProvisioner implements IJourneyProvisioner
{
    private static readonly Tags = ['temporary', 'teardown'];
    private static readonly GraphName = 'journey-graph';
    private static readonly SolutionIdPrefix = 'journey-solution-';
    private static readonly EnvironmentPrefix = 'journey1-';
    private static readonly EnvironmentQueryKey = 'environment';
    private static readonly IdpLabelSuffix = '-idp';
    private readonly created: Created = {};

    public constructor(
        private readonly invoker: ActInvoker,
        private readonly config: JourneyRunConfig,
        private readonly environments: EnvironmentProvisioner = new EnvironmentProvisioner(invoker),
        private readonly graphs: GraphProvisioner = new GraphProvisioner(invoker),
    )
    {
    }

    /** Builds the configured provisioner from the environment, or the fail-closed default when no console is set. */
    public static FromEnv(env: NodeJS.ProcessEnv = process.env): IJourneyProvisioner
    {
        const console = env[JourneyEnvVar.Console]?.trim() ?? '';
        if (console === '')
        {
            return new UnavailableJourneyProvisioner();
        }
        const timeout = Number(env[JourneyEnvVar.TimeoutSeconds]);
        const config: JourneyRunConfig = {
            Console: console,
            ClientId: ActJourneyProvisioner.Required(env, JourneyEnvVar.ClientId),
            TenantIdpPublicIssuerBase: ActJourneyProvisioner.Required(env, JourneyEnvVar.PublicIssuerBase),
            EmailDomain: ActJourneyProvisioner.Required(env, JourneyEnvVar.EmailDomain),
            TimeoutSeconds: Number.isFinite(timeout) && timeout > 0 ? timeout : ProcessActInvoker.DefaultTimeoutSeconds,
        };
        return new ActJourneyProvisioner(new ProcessActInvoker(console, config.TimeoutSeconds), config);
    }

    public async Provision(target: ResolvedTarget, runId: string, log: RunLogger): Promise<JourneyPlan>
    {
        const tenant = target.Tenant;
        // The tenant record's ownerEmail is a pre-placement placeholder (owner@<tenant>.<domain>) that does NOT
        // authenticate; the realm Owner is seeded at the placement-assigned console/serving host. Pass the placeholder
        // at create (the host is unknown pre-placement); the LOGIN email is derived from the serving label below.
        const placeholderOwnerEmail = `owner@${tenant}.${this.config.EmailDomain}`;
        await this.invoker.Invoke(Area.Tenant, Verb.Create, {}, {
            id: tenant,
            displayName: `autonomous e2e journey ${runId}`,
            clientId: this.config.ClientId,
            ownerEmail: placeholderOwnerEmail,
            tags: ActJourneyProvisioner.Tags,
        });
        this.created.TenantId = tenant;
        log.Info('journey tenant created', { tenant, tags: ActJourneyProvisioner.Tags });

        const environment = ActJourneyProvisioner.EnvironmentPrefix + runId;
        await this.environments.Create(tenant, environment, log, EnvironmentPurpose.Development);
        await this.graphs.Create(tenant, environment, ActJourneyProvisioner.GraphName, `autonomous e2e journey graph ${runId}`, log);

        // A disposable tenant's hive host is placement-assigned (<tenant>-<suffix>), so the static profile host is dead
        // (NXDOMAIN). Ask placement for the live serving label — idempotent for an already-placed tenant — and derive
        // the WebSocket host, the IdP issuer and the owner login host from it, keeping the profile host only as the
        // scheme/zone/path template.
        const placed = ActJourneyProvisioner.Fields((await this.invoker.Invoke(Area.Placement, Verb.Request, { id: tenant }, undefined)).Body);
        const servingLabel = ActJourneyProvisioner.Require(placed['label'], 'placement request label');
        const graphWsUrl = ActJourneyProvisioner.GraphWsUrl(target.GraphWs, servingLabel, environment);
        const issuerBase = ActJourneyProvisioner.IssuerBaseFor(this.config.TenantIdpPublicIssuerBase, servingLabel);
        // The realm Owner authenticates at the console/serving host (owner@<servingLabel>.<domain>), not the tenant-id
        // placeholder; that divergence (padmin #58c serving label) is what broke a tenant-id login.
        const servingOwnerEmail = `owner@${servingLabel}.${this.config.EmailDomain}`;
        log.Info('journey placement resolved', { tenant, servingLabel });

        const registered = ActJourneyProvisioner.Fields(
            (await this.invoker.Invoke(Area.TenantRealm, Verb.RegisterLoginClient, { id: tenant }, {})).Body);
        const clientId = ActJourneyProvisioner.Require(registered['clientId'], 'register-login-client clientId');
        const clientSecret = ActJourneyProvisioner.Require(registered['secret'], 'register-login-client secret');
        const redirects = registered['redirectUris'];
        const redirectUri = ActJourneyProvisioner.Require(Array.isArray(redirects) ? redirects[0] : undefined, 'register-login-client redirectUris');

        const reset = ActJourneyProvisioner.Fields((await this.invoker.Invoke(Area.TenantRealm, Verb.ResetOwnerPassword, { id: tenant }, {})).Body);
        const ownerPassword = ActJourneyProvisioner.Require(reset['ownerPassword'], 'reset-owner-password ownerPassword');
        // Prefer the authoritative owner email the reset action reports; fall back to the serving-host form, never the
        // non-authenticating tenant-id placeholder.
        const recordedOwnerEmail = ActJourneyProvisioner.OptionalText(reset['ownerEmail']) ?? servingOwnerEmail;
        log.Info('journey login client + owner ready', { tenant, environment });

        return {
            Tenant: tenant,
            Environment: environment,
            GraphName: ActJourneyProvisioner.GraphName,
            SolutionId: ActJourneyProvisioner.SolutionIdPrefix + runId,
            GraphWsUrl: graphWsUrl,
            TenantRealm: { IssuerBase: issuerBase, Realm: tenant },
            LoginClient: { ClientId: clientId, ClientSecret: clientSecret, RedirectUri: redirectUri },
            Owner: { Email: recordedOwnerEmail, Password: ownerPassword },
        };
    }

    public async Teardown(log: RunLogger): Promise<void>
    {
        const tenant = this.created.TenantId;
        if (tenant === undefined)
        {
            return;
        }
        try
        {
            await this.invoker.Invoke(Area.Tenant, Verb.Delete, { id: tenant }, { cascade: true });
            log.Info('journey tenant deleted (cascade)', { tenant });
        }
        catch (error)
        {
            log.Warn('journey teardown failed', { tenant, error: error instanceof Error ? error.message : String(error) });
        }
    }

    private static Required(env: NodeJS.ProcessEnv, key: JourneyEnvVar): string
    {
        const value = env[key]?.trim() ?? '';
        if (value === '')
        {
            throw new JourneyProvisionError(`autonomous e2e journey run config is missing ${key}`);
        }
        return value;
    }

    /**
     * Builds the environment's WebSocket URL from the profile host as a template: it swaps the first DNS label for the
     * placement serving label (the live hive host) and keeps the scheme, the rest of the zone and the path, then sets
     * the environment query. e.g. wss://journey-1-e2e.hives…/ws + label journey-1-e2e-ab34 → wss://journey-1-e2e-ab34.hives…/ws?environment=…
     */
    private static GraphWsUrl(template: string, servingLabel: string, environment: string): string
    {
        const url = new URL(template);
        const labels = url.hostname.split('.');
        labels[0] = servingLabel;
        url.hostname = labels.join('.');
        url.searchParams.set(ActJourneyProvisioner.EnvironmentQueryKey, environment);
        return url.toString();
    }

    /**
     * Builds the tenant realm's public issuer base from the configured template the same way as {@link GraphWsUrl}:
     * the tenant IdP is served at a placement-assigned host `<servingLabel>-idp.<zone>`, where the zone is the
     * template host minus its first DNS label. Scheme and any path are kept; no trailing slash (the login client
     * appends `/realms/<realm>`). e.g. https://journey-1-e2e-idp.hives… + label journey-1-e2e-ab34 →
     * https://journey-1-e2e-ab34-idp.hives…
     */
    private static IssuerBaseFor(template: string, servingLabel: string): string
    {
        const url = new URL(template);
        const zone = url.hostname.split('.').slice(1).join('.');
        const host = zone === '' ? `${servingLabel}${ActJourneyProvisioner.IdpLabelSuffix}` : `${servingLabel}${ActJourneyProvisioner.IdpLabelSuffix}.${zone}`;
        const path = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
        return `${url.protocol}//${host}${path}`;
    }

    private static Fields(body: unknown): Record<string, unknown>
    {
        return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    }

    private static Require(value: unknown, what: string): string
    {
        if (typeof value !== 'string' || value === '')
        {
            throw new JourneyProvisionError(`${what} missing from the governed-action response`);
        }
        return value;
    }

    private static OptionalText(value: unknown): string | undefined
    {
        return typeof value === 'string' && value !== '' ? value : undefined;
    }
}
