import { TestCase, TestSuite } from '../runner/test-case.js';
import { RunLogger } from '../logging/run-logger.js';
import { RunContext } from '../runs/run-context.js';
import { ResolvedTarget } from '../targets/resolved-target.js';
import { ClientCredentials, LoginDriver, LoginResult, OidcLoginClient } from '../identity/oidc-login-client.js';
import { TokenClaims } from '../identity/token-claims.js';
import { ProcessCommandRunner } from '../identity/command-runner.js';
import { ThrowawayParentIdp } from '../identity/throwaway-parent-idp.js';
import { ThrowawayParentFederationProvisioner } from '../identity/throwaway-parent-federation-provisioner.js';
import { FederationPlan, FederationProvisioner, UnavailableFederationProvisioner } from '../identity/federation-provisioner.js';
import { ExternalFederationProvisioner } from '../identity/external-federation-provisioner.js';
import { ActFederationProvisioner } from '../federation/act-federation-provisioner.js';
import { ProcessActInvoker } from '../federation/act-invoker.js';
import { FederationEnvVar, FederationRunConfig } from '../federation/federation-run-config.js';

/**
 * The code-driven federated-parent login journey. Setup provisions an isolated, tagged test tenant
 * and federation (via the governed-action seam the agent triggers); each test case drives a real
 * OIDC login in process and asserts on the raw id-token claims; Teardown removes everything.
 *
 * Four assertions (design identity/2026-12-19-federated-login-journey-test-design.md §1):
 *   A. A federated operator (in the run's operator group) lands on the tenant with `admin`.
 *   B. A federated principal in no operator group signs in but gets NO `admin` (no implicit admin).
 *   C. The tenant's local break-glass Owner still signs in with `admin`.
 *   D. Isolation: the operator group is the test tenant's own per-tenant group, mapped to `admin` only in the test tenant realm.
 */
export class FederatedLoginSuite implements TestSuite
{
    public static readonly SuiteName = 'federated-login';
    private static readonly TestTimeout = 120_000;

    public readonly Name = FederatedLoginSuite.SuiteName;
    public readonly RequiresTarget = true;
    public readonly TestTimeoutMs = FederatedLoginSuite.TestTimeout;

    private plan: FederationPlan | undefined;

    public constructor(
        private readonly target: ResolvedTarget,
        private readonly runId: string,
        private readonly provisioner: FederationProvisioner,
        private readonly login: LoginDriver,
    )
    {
    }

    /** Builds the suite with the real login client and the provisioner the environment selects. */
    public static Create(context: RunContext): FederatedLoginSuite
    {
        if (context.Target === null)
        {
            throw new Error(`suite '${FederatedLoginSuite.SuiteName}' requires a target`);
        }
        return new FederatedLoginSuite(context.Target, context.RunId, FederatedLoginSuite.Provisioner(context.RunId), new OidcLoginClient());
    }

    /**
     * With a pragmatic-act console named: the act-driven provisioner (the plan is assembled by governed actions).
     * Otherwise, with a plan file AND a parent-target file named: the throwaway-parent provisioner (disposable parent
     * IdP per run). With only a plan file: the external plan provisioner. Otherwise the fail-closed stub.
     */
    public static Provisioner(runId: string, env: NodeJS.ProcessEnv = process.env): FederationProvisioner
    {
        const fedConsole = env[FederationEnvVar.Console]?.trim() ?? '';
        if (fedConsole !== '')
        {
            const config = FederationRunConfig.FromEnv(env);
            return new ActFederationProvisioner(new ProcessActInvoker(fedConsole, config.TimeoutSeconds), config);
        }
        const planPath = env[ExternalFederationProvisioner.PlanPathEnvVar]?.trim() ?? '';
        if (planPath === '')
        {
            return new UnavailableFederationProvisioner();
        }
        const targetFile = env[ThrowawayParentFederationProvisioner.TargetFileEnvVar]?.trim() ?? '';
        if (targetFile === '')
        {
            return new ExternalFederationProvisioner(planPath);
        }
        const timeout = Number(env[ThrowawayParentFederationProvisioner.PlanTimeoutEnvVar]);
        const parent = new ThrowawayParentIdp(new ProcessCommandRunner(), ThrowawayParentIdp.OptionsFromEnv(runId, env));
        return Number.isFinite(timeout) && timeout > 0
            ? new ThrowawayParentFederationProvisioner(parent, targetFile, planPath, timeout)
            : new ThrowawayParentFederationProvisioner(parent, targetFile, planPath);
    }

    public async Setup(log: RunLogger): Promise<void>
    {
        this.plan = await this.provisioner.Provision(this.target, this.runId, log);
        log.Info('federation provisioned', {
            testTenant: this.plan.TestTenant,
            operatorGroup: this.plan.OperatorGroup,
            groupMappedRealms: this.plan.GroupMappedRealms,
        });
    }

    public Tests(): TestCase[]
    {
        return [
            { Name: 'A-federated-operator-is-admin', Run: (log) => this.AssertFederatedOperatorIsAdmin(log) },
            { Name: 'B-no-implicit-admin', Run: (log) => this.AssertNoImplicitAdmin(log) },
            { Name: 'C-break-glass-owner-is-admin', Run: (log) => this.AssertBreakGlassOwnerIsAdmin(log) },
            { Name: 'D-operator-isolated-from-staff', Run: (log) => this.AssertOperatorIsolatedFromStaff(log) },
        ];
    }

    public async Teardown(log: RunLogger): Promise<void>
    {
        await this.provisioner.Teardown(log);
    }

    /** A. The synthetic operator federates in and receives `admin`, carrying its operator group. */
    private async AssertFederatedOperatorIsAdmin(log: RunLogger): Promise<void>
    {
        const plan = this.Plan();
        const result = await this.login.LoginFederated(plan.TenantRealm, FederatedLoginSuite.ClientOf(plan), plan.Operator);
        FederatedLoginSuite.LogClaims(log, result);
        if (!TokenClaims.HasAdmin(result.Claims))
        {
            throw new Error(`federated operator did not receive 'admin'; roles=${JSON.stringify(result.Claims.roles)}`);
        }
        if (!result.Claims.groups.includes(plan.OperatorGroup))
        {
            throw new Error(`operator token did not carry group ${plan.OperatorGroup}; groups=${JSON.stringify(result.Claims.groups)}`);
        }
    }

    /**
     * B. A federated principal in no operator group signs in but gets no `admin`.
     *
     * Verified platform behaviour is deny-by-default: role resolution grants no tenant role without a
     * mapping, so `roles` is empty. (The design note's "environment-admin only" is unverified — realm
     * roles are deny-by-default and `environment-admin` is an application role, not a tenant-role
     * fallback; see the PR notes. The load-bearing assertion is the absence of `admin`.)
     */
    private async AssertNoImplicitAdmin(log: RunLogger): Promise<void>
    {
        const plan = this.Plan();
        const result = await this.login.LoginFederated(plan.TenantRealm, FederatedLoginSuite.ClientOf(plan), plan.PlainPrincipal);
        FederatedLoginSuite.LogClaims(log, result);
        if (TokenClaims.HasAdmin(result.Claims))
        {
            throw new Error(`principal in no operator group received 'admin'; roles=${JSON.stringify(result.Claims.roles)}`);
        }
    }

    /** C. The tenant's local break-glass Owner signs in through the local-sign-in path and receives `admin`. */
    private async AssertBreakGlassOwnerIsAdmin(log: RunLogger): Promise<void>
    {
        const plan = this.Plan();
        const result = await this.login.LoginLocal(plan.TenantRealm, FederatedLoginSuite.ClientOf(plan), plan.BreakGlassOwner, { LocalMarker: true });
        FederatedLoginSuite.LogClaims(log, result);
        if (!TokenClaims.HasAdmin(result.Claims))
        {
            throw new Error(`break-glass owner did not receive 'admin'; roles=${JSON.stringify(result.Claims.roles)}`);
        }
    }

    /**
     * D (isolation, structural). The operator group must be the test tenant's own per-tenant group (bound to its realm), mapped to `admin` only in
     * the test tenant realm — never in a shared group and never into staff. A live staff-realm login
     * negative is deliberately not attempted: staff is a production realm (and the staff guard refuses
     * it as a target). This checks the invariant the provisioner must uphold.
     */
    private async AssertOperatorIsolatedFromStaff(log: RunLogger): Promise<void>
    {
        const plan = this.Plan();
        if (!plan.OperatorGroup.includes(plan.TenantRealm.Realm))
        {
            throw new Error(`operator group '${plan.OperatorGroup}' is not tenant-scoped (missing the test tenant realm '${plan.TenantRealm.Realm}'); a shared group would grant admin beyond the test tenant`);
        }
        const mapped = plan.GroupMappedRealms;
        if (mapped.length !== 1 || mapped[0] !== plan.TenantRealm.Realm)
        {
            throw new Error(`operator group is mapped into ${JSON.stringify(mapped)}; it must map only into the test tenant realm '${plan.TenantRealm.Realm}'`);
        }
        log.Info('isolation holds: per-tenant operator group mapped only into the test tenant', {
            operatorGroup: plan.OperatorGroup,
            tenantRealm: plan.TenantRealm.Realm,
        });
    }

    private Plan(): FederationPlan
    {
        if (this.plan === undefined)
        {
            throw new Error('federation plan is unset; suite Setup did not complete');
        }
        return this.plan;
    }

    private static ClientOf(plan: FederationPlan): ClientCredentials
    {
        return { ClientId: plan.ClientId, ClientSecret: plan.ClientSecret, RedirectUri: plan.RedirectUri };
    }

    private static LogClaims(log: RunLogger, result: LoginResult): void
    {
        log.Info('login succeeded', { sub: result.Claims.sub, roles: result.Claims.roles, groups: result.Claims.groups, appRoles: result.Claims.appRoles });
    }
}
