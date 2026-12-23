import { readFileSync } from 'node:fs';
import { FederationPlan, FederationProvisioner } from '../identity/federation-provisioner.js';
import { Credentials } from '../identity/oidc-login-client.js';
import { RunLogger } from '../logging/run-logger.js';
import { ResolvedTarget } from '../targets/resolved-target.js';
import { ActExecuted, ActInvocationError, ActInvoker } from './act-invoker.js';
import { FederationConfigError, FederationHive, FederationRunConfig } from './federation-run-config.js';

/** Raised when a governed action executed but the run cannot proceed on what it returned. Never carries a value. */
export class FederationProvisionError extends Error
{
}

/** The command areas of the governed actions used here. */
enum ActArea
{
    Tenant = 'tenant',
    Hive = 'hive',
    Provision = 'provision',
    TenantRealm = 'tenant-realm',
    OrgOperators = 'org-operators',
}

/** The verbs of the governed actions used here. */
enum ActVerb
{
    Create = 'create',
    Delete = 'delete',
    Run = 'run',
    RegisterLoginClient = 'register-login-client',
    DeregisterLoginClient = 'deregister-login-client',
    ResetOwnerPassword = 'reset-owner-password',
    DeregisterBroker = 'deregister-broker',
    Seed = 'seed',
    Teardown = 'teardown',
    SeedPrincipal = 'seed-principal',
    TeardownPrincipal = 'teardown-principal',
}

/** The tenant realm admin target sent with the login-client actions. Carries secrets: never logged. */
interface IdpTargetFields
{
    idpTarget: { adminUrl: string; publicIssuerBase: string };
    idpTargetCredential: { adminToken: string; ca: string };
}

/** What Provision has created so far, so Teardown undoes exactly that. */
interface CreatedArtifacts
{
    TenantId?: string;
    HiveId?: string;
    LoginClient?: { Id: string; Target: IdpTargetFields };
    OperatorPrincipalId?: string;
    PlainPrincipalId?: string;
}

/**
 * Assembles the FederationPlan by invoking the platform's governed actions, and undoes them in reverse order.
 * The test tenant is the target's fixed tenant; the run id only disambiguates account, client and principal names.
 */
export class ActFederationProvisioner implements FederationProvisioner
{
    private static readonly Tags = ['temporary', 'teardown'];
    private static readonly ConflictKind = 'conflict';
    private static readonly ConflictStatus = 409;

    private created: CreatedArtifacts = {};

    public constructor(
        private readonly invoker: ActInvoker,
        private readonly config: FederationRunConfig,
    )
    {
    }

    public async Provision(target: ResolvedTarget, runId: string, log: RunLogger): Promise<FederationPlan>
    {
        const config = this.config;
        const tenant = target.Tenant;
        const ownerEmail = config.OwnerEmail ?? this.Email('owner', runId);
        const redirectUri = config.RedirectUri ?? `https://${tenant}.hives.pragmatic-tech.ai/oidc/callback`;
        // Read before anything is created, so a bad CA path fails with nothing to tear down.
        const idp = this.IdpTarget();
        this.created = {};

        const createdBody = await this.CreateTenant(tenant, ownerEmail, log);
        const owner = ActFederationProvisioner.Fields(createdBody['owner']);
        let recordedOwnerEmail = ActFederationProvisioner.OptionalText(createdBody['ownerEmail'])
            ?? ActFederationProvisioner.OptionalText(owner['email'])
            ?? ownerEmail;

        if (config.ProvisionHive === undefined)
        {
            log.Info('provision run skipped', { testTenant: tenant });
        }
        else
        {
            await this.RunProvision(tenant, config.ProvisionHive, log);
        }

        const clientId = `e2e-fedlogin-${runId}`;
        const registered = await this.invoker.Invoke(ActArea.TenantRealm, ActVerb.RegisterLoginClient, { id: tenant },
            { clientId, redirectUris: [redirectUri], ...idp });
        this.created.LoginClient = { Id: clientId, Target: idp };
        const client = ActFederationProvisioner.Fields(registered.Body);
        const clientSecret = ActFederationProvisioner.Require(client['secret'], 'register-login-client secret');
        const redirects = client['redirectUris'];
        const registeredRedirect = ActFederationProvisioner.Require(Array.isArray(redirects) ? redirects[0] : undefined, 'register-login-client redirectUris');
        log.Info('login client registered', { testTenant: tenant, clientId });

        // The in-hive realm seeds the break-glass Owner but reveals no password at tenant create, so assertion C's owner
        // password is obtained authoritatively here, from the governed owner-password reset against the tenant's own hive
        // realm (the same per-call IdP target the login-client register used). It resets only the tenant's recorded Owner.
        const resetBody = ActFederationProvisioner.Fields(
            (await this.invoker.Invoke(ActArea.TenantRealm, ActVerb.ResetOwnerPassword, { id: tenant }, { ...idp })).Body);
        const ownerPassword = ActFederationProvisioner.Require(resetBody['ownerPassword'], 'reset-owner-password ownerPassword');
        recordedOwnerEmail = ActFederationProvisioner.OptionalText(resetBody['ownerEmail']) ?? recordedOwnerEmail;
        log.Info('owner password reset', { testTenant: tenant });

        // The operator is seeded via the same autonomous, tenant-keyed seed-principal, with operator:true so the control
        // plane mints its id AND adds it to THIS tenant's own per-tenant admin group (server-derived; the plan's
        // OperatorGroup is whatever the action reports it mapped, never a value we chose).
        const operatorEmail = this.Email('op', runId);
        const seeded = await this.invoker.Invoke(ActArea.OrgOperators, ActVerb.SeedPrincipal, { id: tenant },
            { email: operatorEmail, displayName: `E2E Operator ${runId}`, operator: true });
        const seededFields = ActFederationProvisioner.Fields(seeded.Body);
        const operatorId = ActFederationProvisioner.Require(seededFields['principalId'], 'seed-principal (operator) principalId');
        const operatorGroup = ActFederationProvisioner.Require(seededFields['group'], 'seed-principal (operator) group');
        this.created.OperatorPrincipalId = operatorId;
        const operator: Credentials = {
            Email: operatorEmail,
            Password: ActFederationProvisioner.Require(seededFields['password'], 'seed-principal (operator) password'),
        };
        log.Info('operator seeded', { principalId: operatorId, operatorGroup });

        const plainEmail = this.Email('plain', runId);
        const plain = await this.invoker.Invoke(ActArea.OrgOperators, ActVerb.SeedPrincipal, { id: tenant },
            { email: plainEmail, displayName: `E2E Plain ${runId}` });
        const plainFields = ActFederationProvisioner.Fields(plain.Body);
        const plainId = ActFederationProvisioner.Require(plainFields['principalId'], 'seed-principal principalId');
        this.created.PlainPrincipalId = plainId;
        const plainPrincipal: Credentials = { Email: plainEmail, Password: ActFederationProvisioner.Require(plainFields['password'], 'seed-principal password') };
        log.Info('plain principal seeded', { principalId: plainId });

        return {
            RunId: runId,
            TestTenant: tenant,
            TenantRealm: { IssuerBase: config.TenantIdpPublicIssuerBase, Realm: tenant },
            ParentRealm: { IssuerBase: config.ParentIssuerBase, Realm: `org-${config.ClientId}` },
            ClientId: clientId,
            ClientSecret: clientSecret,
            RedirectUri: registeredRedirect,
            OperatorGroup: operatorGroup,
            GroupMappedRealms: [tenant],
            Operator: operator,
            PlainPrincipal: plainPrincipal,
            BreakGlassOwner: { Email: recordedOwnerEmail, Password: ownerPassword },
        };
    }

    public async Teardown(log: RunLogger): Promise<void>
    {
        const { TenantId: tenant, HiveId: hive, LoginClient: client, OperatorPrincipalId: operator, PlainPrincipalId: plain } = this.created;
        this.created = {};
        if (tenant === undefined)
        {
            return;
        }
        if (plain !== undefined)
        {
            await this.Undo(ActArea.OrgOperators, ActVerb.TeardownPrincipal, { id: tenant, principalId: plain }, undefined, log);
        }
        if (operator !== undefined)
        {
            await this.Undo(ActArea.OrgOperators, ActVerb.TeardownPrincipal, { id: tenant, principalId: operator }, undefined, log);
        }
        if (client !== undefined)
        {
            await this.Undo(ActArea.TenantRealm, ActVerb.DeregisterLoginClient, { id: tenant, clientId: client.Id }, client.Target, log);
        }
        await this.Undo(ActArea.Tenant, ActVerb.DeregisterBroker, { id: tenant }, undefined, log);
        // A tenant with hives cannot be deleted, so a hive this run provisioned goes first.
        if (hive !== undefined)
        {
            await this.Undo(ActArea.Hive, ActVerb.Delete, { id: hive }, undefined, log);
        }
        await this.Undo(ActArea.Tenant, ActVerb.Delete, { id: tenant }, undefined, log);
    }

    /** Creates the test tenant; on a conflict, removes the leftover of an earlier failed run and retries once. */
    private async CreateTenant(tenant: string, ownerEmail: string, log: RunLogger): Promise<Record<string, unknown>>
    {
        const create = (): Promise<ActExecuted> => this.invoker.Invoke(ActArea.Tenant, ActVerb.Create, {}, {
            id: tenant,
            displayName: `E2E federated login ${tenant}`,
            clientId: this.config.ClientId,
            ownerEmail,
            tags: ActFederationProvisioner.Tags,
        });
        let executed: ActExecuted;
        try
        {
            executed = await create();
        }
        catch (e)
        {
            if (!ActFederationProvisioner.IsConflict(e))
            {
                throw e;
            }
            log.Warn('test tenant already exists; removing the leftover and retrying', { testTenant: tenant });
            await this.Undo(ActArea.Tenant, ActVerb.DeregisterBroker, { id: tenant }, undefined, log);
            await this.Undo(ActArea.Tenant, ActVerb.Delete, { id: tenant }, undefined, log);
            executed = await create();
        }
        this.created.TenantId = tenant;
        log.Info('test tenant created', { testTenant: tenant });
        return ActFederationProvisioner.Fields(executed.Body);
    }

    /** Provisions a hive for the existing tenant and returns the response's one-time `secrets`. */
    private async RunProvision(tenant: string, hive: FederationHive, log: RunLogger): Promise<Record<string, unknown>>
    {
        const executed = await this.invoker.Invoke(ActArea.Provision, ActVerb.Run, {}, {
            client: { id: this.config.ClientId, existing: true },
            tenant: { id: tenant, existing: true },
            hive: { id: hive.Id, displayName: hive.DisplayName, cluster: hive.Cluster, registry: hive.Registry },
            tags: ActFederationProvisioner.Tags,
        });
        this.created.HiveId = hive.Id;
        log.Info('provision run executed', { testTenant: tenant, hiveId: hive.Id });
        return ActFederationProvisioner.Fields(ActFederationProvisioner.Fields(executed.Body)['secrets']);
    }

    /** One best-effort cleanup step: a failure is logged and never blocks the others. */
    private async Undo(area: ActArea, verb: ActVerb, params: Record<string, string>, body: unknown, log: RunLogger): Promise<void>
    {
        try
        {
            await this.invoker.Invoke(area, verb, params, body);
            log.Info('teardown step done', { area, verb });
        }
        catch (e)
        {
            log.Warn('teardown step failed', { area, verb, error: e instanceof Error ? e.message : String(e) });
        }
    }

    private IdpTarget(): IdpTargetFields
    {
        let ca: string;
        try
        {
            ca = readFileSync(this.config.TenantIdpCaFile, 'utf8');
        }
        catch (e)
        {
            throw new FederationConfigError(`cannot read the tenant IdP CA file '${this.config.TenantIdpCaFile}': ${(e as NodeJS.ErrnoException).code ?? 'error'}`);
        }
        return {
            idpTarget: { adminUrl: this.config.TenantIdpAdminUrl, publicIssuerBase: this.config.TenantIdpPublicIssuerBase },
            idpTargetCredential: { adminToken: this.config.TenantIdpAdminToken, ca },
        };
    }

    private Email(local: string, runId: string): string
    {
        return `${local}-${runId}@${this.config.EmailDomain}`;
    }

    private static IsConflict(e: unknown): boolean
    {
        return e instanceof ActInvocationError
            && (e.Kind === ActFederationProvisioner.ConflictKind || e.Status === ActFederationProvisioner.ConflictStatus);
    }

    private static Fields(value: unknown): Record<string, unknown>
    {
        return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
    }

    private static OptionalText(value: unknown): string | undefined
    {
        return typeof value === 'string' && value !== '' ? value : undefined;
    }

    private static Require(value: unknown, what: string): string
    {
        const text = ActFederationProvisioner.OptionalText(value);
        if (text === undefined)
        {
            throw new FederationProvisionError(`response is missing ${what}`);
        }
        return text;
    }
}
