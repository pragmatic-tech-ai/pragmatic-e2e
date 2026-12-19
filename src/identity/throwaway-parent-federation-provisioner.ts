import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { RunLogger } from '../logging/run-logger.js';
import { ResolvedTarget } from '../targets/resolved-target.js';
import { ExternalFederationProvisioner } from './external-federation-provisioner.js';
import { FederationPlan, FederationProvisioner } from './federation-provisioner.js';
import { ParentTarget, ParentTargetGuard, ParentTargetRefusal } from './parent-target.js';
import { ThrowawayParentIdp } from './throwaway-parent-idp.js';

/** Raised when the agent's plan never appeared. */
export class FederationPlanTimeoutError extends Error
{
}

/**
 * Federation provisioner for a run-scoped throwaway parent IdP (design section 10).
 *
 * Provision: starts the disposable parent, publishes its coordinates (a ParentTarget, mode 0600) to
 * `targetFile`, then waits for the agent to write the plan file. Between those two moments the
 * agent triggers the governed actions (tenant.create with `temporary`+`teardown`, gating.set,
 * placement.request, provision.run, org-operators.seed) passing that target as the per-call parent
 * target; the harness holds no console credentials, so it never calls them itself. The plan is then
 * checked: the tenant must delegate to THIS run's parent (not another, never production).
 * Teardown: always removes the throwaway parent; platform-side teardown stays the agent's.
 */
export class ThrowawayParentFederationProvisioner implements FederationProvisioner
{
    public static readonly TargetFileEnvVar = 'PRAGMATIC_E2E_PARENT_TARGET_FILE';
    public static readonly PlanTimeoutEnvVar = 'PRAGMATIC_E2E_PLAN_TIMEOUT_MS';
    private static readonly DefaultPlanTimeoutMs = 30 * 60_000;
    private static readonly PlanPollMs = 2_000;
    private static readonly TargetFileMode = 0o600;

    public constructor(
        private readonly parent: ThrowawayParentIdp,
        private readonly targetFile: string,
        private readonly planFile: string,
        private readonly planTimeoutMs: number = ThrowawayParentFederationProvisioner.DefaultPlanTimeoutMs,
    )
    {
    }

    public async Provision(target: ResolvedTarget, runId: string, log: RunLogger): Promise<FederationPlan>
    {
        const parent = await this.parent.Start(log);
        this.Publish(parent);
        log.Info('parent target published; waiting for the agent-written federation plan', { targetFile: this.targetFile, planFile: this.planFile });
        await this.WaitForPlan();
        const plan = await new ExternalFederationProvisioner(this.planFile).Provision(target, runId, log);
        ThrowawayParentFederationProvisioner.CheckPlanUsesParent(plan, parent);
        return plan;
    }

    public async Teardown(log: RunLogger): Promise<void>
    {
        await this.parent.Stop(log);
    }

    /** The plan must point the tenant at the throwaway parent of this run and never at production. */
    public static CheckPlanUsesParent(plan: FederationPlan, parent: Pick<ParentTarget, 'PublicIssuerBase'>): void
    {
        ParentTargetGuard.CheckUrl(plan.ParentRealm.IssuerBase, 'plan.ParentRealm.IssuerBase');
        if (plan.ParentRealm.IssuerBase !== parent.PublicIssuerBase)
        {
            throw new ParentTargetRefusal(`plan parent issuer '${plan.ParentRealm.IssuerBase}' is not this run's throwaway parent '${parent.PublicIssuerBase}'`);
        }
    }

    private Publish(parent: ParentTarget): void
    {
        mkdirSync(dirname(this.targetFile), { recursive: true });
        writeFileSync(this.targetFile, JSON.stringify(parent, null, 2), { mode: ThrowawayParentFederationProvisioner.TargetFileMode });
    }

    private async WaitForPlan(): Promise<void>
    {
        const deadline = Date.now() + this.planTimeoutMs;
        while (!existsSync(this.planFile))
        {
            if (Date.now() > deadline)
            {
                throw new FederationPlanTimeoutError(`no federation plan appeared at '${this.planFile}' within ${this.planTimeoutMs} ms`);
            }
            await new Promise<void>((resolve) => setTimeout(resolve, ThrowawayParentFederationProvisioner.PlanPollMs));
        }
    }
}
