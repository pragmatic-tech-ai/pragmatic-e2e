import { TargetProfile } from './target-profile.js';
import { TargetProfiles } from './target-profiles.js';

/** Raised when the guard refuses a target. */
export class StaffGuardRefusal extends Error
{
}

/**
 * Fail-closed guard (spec 4.4). A target is accepted only if its tenant is on the
 * explicit allowlist AND is not a staff tenant. Staff is never a valid run target.
 */
export class StaffGuard
{
    /**
     * v2 SEAM (spec 4.5): staff may only ever be a read-only replica SOURCE, under a
     * separate narrowly-scoped credential. Deliberately empty and not consulted by
     * CheckTarget; replica support is not implemented in v1.
     */
    public static readonly ReplicaSourceAllowlist: readonly string[] = [];

    public constructor(
        private readonly allowedTargetTenants: readonly string[],
        private readonly staffTenants: readonly string[],
    )
    {
    }

    public static FromProfiles(profiles: TargetProfiles): StaffGuard
    {
        return new StaffGuard(profiles.AllowedTargetTenants, profiles.StaffTenants);
    }

    /** Throws StaffGuardRefusal unless the profile is a permitted run target. */
    public CheckTarget(profile: TargetProfile | undefined | null): void
    {
        if (!profile) throw new StaffGuardRefusal('target is unknown or unresolved');
        const tenant = typeof profile.tenant === 'string' ? profile.tenant.trim() : '';
        if (tenant === '') throw new StaffGuardRefusal(`target '${profile.name}' has no tenant`);
        if (this.staffTenants.length === 0) throw new StaffGuardRefusal('staff tenant list is empty; refusing (fail-closed)');
        if (this.staffTenants.some((s) => StaffGuard.Same(s, tenant)))
        {
            throw new StaffGuardRefusal(`target '${profile.name}' resolves to the staff tenant; staff is never a run target`);
        }
        if (!this.allowedTargetTenants.some((a) => StaffGuard.Same(a, tenant)))
        {
            throw new StaffGuardRefusal(`target '${profile.name}' tenant is not on the target allowlist`);
        }
    }

    /** v2 seam: replica sources are not supported yet, so this always refuses. */
    public CheckReplicaSource(_profile: TargetProfile): void
    {
        throw new StaffGuardRefusal('replica sources are not implemented (v2)');
    }

    private static Same(a: string, b: string): boolean
    {
        return a.trim().toLowerCase() === b.trim().toLowerCase();
    }
}
