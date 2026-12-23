import { RunLogger } from '../logging/run-logger.js';
import { ResolvedTarget } from '../targets/resolved-target.js';
import { Credentials, RealmEndpoint } from './oidc-login-client.js';

/**
 * The provisioned world a federated-login run asserts against (Setup's output). The provisioner
 * creates an isolated, `temporary`+`teardown`-tagged test tenant and records exactly where the
 * synthetic operator group is mapped — the isolation invariant assertion D checks.
 */
export interface FederationPlan
{
    RunId: string;
    /** The isolated test tenant created for this run. */
    TestTenant: string;
    /** The test tenant's own IdP realm, which delegates human login to the parent. */
    TenantRealm: RealmEndpoint;
    /** The shared org parent realm (`org-<clientId>`). */
    ParentRealm: RealmEndpoint;
    /** The confidential client + redirect the harness logs in through. */
    ClientId: string;
    ClientSecret: string;
    RedirectUri: string;
    /** The run-scoped per-tenant operator group, e.g. `/e2e-operators-<runId>` (NOT the shared org-admin group). */
    OperatorGroup: string;
    /** Realm ids into which `OperatorGroup` is mapped to `admin`; must be the test tenant realm only. */
    GroupMappedRealms: string[];
    /** The synthetic operator (a member of `OperatorGroup`). */
    Operator: Credentials;
    /** A synthetic principal in NO operator group (proves no implicit admin). */
    PlainPrincipal: Credentials;
    /** The test tenant's local break-glass Owner. */
    BreakGlassOwner: Credentials;
}

/**
 * Setup/Teardown seam for the federated-login suite. The agent triggers governed actions; the
 * concrete implementation and the one-time org-wide federation enablement are separate lanes:
 *   - E-fed-2 (platform-admin / tenant-idp): per-tenant operator-group targeting (§6.2), seed a
 *     federated operator + group membership (§6.3), teardown of parent-realm artifacts (§6.4).
 *   - E-fed-3: enable federation org-wide (the one-time prod seam enablement).
 * Until those land, the registry wires `UnavailableFederationProvisioner`, so a live run refuses
 * clearly instead of passing falsely. See identity/2026-12-19-federated-login-journey-test-design.md.
 */
export interface FederationProvisioner
{
    /** Creates + seeds the isolated test tenant and federation; returns the plan the tests assert on. */
    Provision(target: ResolvedTarget, runId: string, log: RunLogger): Promise<FederationPlan>;
    /** Removes everything Provision created, on every exit path. */
    Teardown(log: RunLogger): Promise<void>;
}

/** Raised when federated-login provisioning cannot run because its gap-actions are not yet wired. */
export class FederationUnavailableError extends Error
{
}

/** Default seam until the E-fed-2 gap-actions and E-fed-3 seam enablement land; refuses a live run. */
export class UnavailableFederationProvisioner implements FederationProvisioner
{
    private static readonly Reason =
        'federated-login provisioning is not yet wired: it needs the E-fed-2 governed actions '
        + '(per-tenant operator group §6.2, seed operator + membership §6.3, teardown §6.4) and the '
        + 'one-time org-wide federation enablement (E-fed-3). '
        + 'See identity/2026-12-19-federated-login-journey-test-design.md.';

    public async Provision(_target: ResolvedTarget, _runId: string, log: RunLogger): Promise<FederationPlan>
    {
        log.Error('federation provisioning unavailable', { reason: UnavailableFederationProvisioner.Reason });
        throw new FederationUnavailableError(UnavailableFederationProvisioner.Reason);
    }

    public async Teardown(_log: RunLogger): Promise<void>
    {
        // Nothing was provisioned, so there is nothing to tear down.
    }
}
