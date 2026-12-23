import { readFileSync } from 'node:fs';
import { RunLogger } from '../logging/run-logger.js';
import { ResolvedTarget } from '../targets/resolved-target.js';
import { FederationPlan, FederationProvisioner } from './federation-provisioner.js';

/** Raised when the externally-supplied federation plan is missing or malformed. */
export class FederationPlanError extends Error
{
}

/**
 * Approach (c): the agent provisions the isolated federation world out of band (governed platform
 * actions) and writes the resulting FederationPlan to a file; this provisioner reads that file and
 * hands the plan to the suite. Teardown is the agent's responsibility — the harness never tears
 * down platform state it did not create — so Teardown here is a no-op that only records the fact.
 */
export class ExternalFederationProvisioner implements FederationProvisioner
{
    public static readonly PlanPathEnvVar = 'PRAGMATIC_E2E_FEDERATION_PLAN';
    private static readonly PlanLoadedMessage = 'federation plan loaded from agent-provisioned file';
    private static readonly TeardownMessage = 'teardown is external (agent-driven); nothing to do in the harness';
    private static readonly StringFields = ['RunId', 'TestTenant', 'ClientId', 'ClientSecret', 'RedirectUri', 'OperatorGroup'];

    public constructor(private readonly planPath: string)
    {
    }

    public async Provision(_target: ResolvedTarget, _runId: string, log: RunLogger): Promise<FederationPlan>
    {
        const plan = ExternalFederationProvisioner.ReadPlan(this.planPath);
        log.Info(ExternalFederationProvisioner.PlanLoadedMessage, {
            planPath: this.planPath,
            testTenant: plan.TestTenant,
            operatorGroup: plan.OperatorGroup,
            groupMappedRealms: plan.GroupMappedRealms,
        });
        return plan;
    }

    public async Teardown(log: RunLogger): Promise<void>
    {
        log.Info(ExternalFederationProvisioner.TeardownMessage, {});
    }

    private static ReadPlan(path: string): FederationPlan
    {
        let text: string;
        try
        {
            text = readFileSync(path, 'utf8');
        }
        catch (e)
        {
            throw new FederationPlanError(`cannot read federation plan '${path}': ${(e as Error).message}`);
        }
        let raw: unknown;
        try
        {
            raw = JSON.parse(text);
        }
        catch (e)
        {
            throw new FederationPlanError(`federation plan is not valid JSON: ${(e as Error).message}`);
        }
        const errors = ExternalFederationProvisioner.Validate(raw);
        if (errors.length > 0)
        {
            throw new FederationPlanError(`invalid federation plan: ${errors.join('; ')}`);
        }
        return raw as FederationPlan;
    }

    /** Returns schema violations; empty when the value is a usable plan. Never echoes secret values. */
    public static Validate(raw: unknown): string[]
    {
        const errors: string[] = [];
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
        {
            return ['plan must be an object'];
        }
        const p = raw as Record<string, unknown>;
        for (const k of ExternalFederationProvisioner.StringFields)
        {
            if (typeof p[k] !== 'string' || p[k] === '')
            {
                errors.push(`${k} must be a non-empty string`);
            }
        }
        ExternalFederationProvisioner.CheckRealm(p.TenantRealm, 'TenantRealm', errors);
        ExternalFederationProvisioner.CheckRealm(p.ParentRealm, 'ParentRealm', errors);
        if (!Array.isArray(p.GroupMappedRealms) || p.GroupMappedRealms.some((x) => typeof x !== 'string' || x === ''))
        {
            errors.push('GroupMappedRealms must be an array of non-empty strings');
        }
        ExternalFederationProvisioner.CheckCredentials(p.Operator, 'Operator', errors);
        ExternalFederationProvisioner.CheckCredentials(p.PlainPrincipal, 'PlainPrincipal', errors);
        ExternalFederationProvisioner.CheckCredentials(p.BreakGlassOwner, 'BreakGlassOwner', errors);
        return errors;
    }

    private static CheckRealm(value: unknown, where: string, errors: string[]): void
    {
        if (typeof value !== 'object' || value === null)
        {
            errors.push(`${where} must be an object`);
            return;
        }
        const r = value as Record<string, unknown>;
        if (typeof r.IssuerBase !== 'string' || r.IssuerBase === '')
        {
            errors.push(`${where}.IssuerBase must be a non-empty string`);
        }
        if (typeof r.Realm !== 'string' || r.Realm === '')
        {
            errors.push(`${where}.Realm must be a non-empty string`);
        }
    }

    private static CheckCredentials(value: unknown, where: string, errors: string[]): void
    {
        if (typeof value !== 'object' || value === null)
        {
            errors.push(`${where} must be an object`);
            return;
        }
        const c = value as Record<string, unknown>;
        if (typeof c.Email !== 'string' || c.Email === '')
        {
            errors.push(`${where}.Email must be a non-empty string`);
        }
        if (typeof c.Password !== 'string' || c.Password === '')
        {
            errors.push(`${where}.Password must be a non-empty string`);
        }
    }
}
