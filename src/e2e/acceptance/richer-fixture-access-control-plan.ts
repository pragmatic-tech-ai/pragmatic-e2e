import type { SecurityCatalogDto, SecurityModelDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import { AccessLevel, BaseRole, PrivilegeAction } from '@pragmatic-tech-ai/pragmatic-identity'
import { RuntimeReaderSecurity } from '../../../repos/pragmatic-platform-admin/src/runtime-reader-security.js'
import { AcceptanceAppBuilder } from './acceptance-app-builder.js'
import { AccessControlAcceptancePlan, type AccessControlAcceptancePrincipals } from './access-control-acceptance-plan.js'

/**
 * Extends the tier-1 access-control acceptance model to the richer fixture:
 *  - the reader reads `task` and `person` organization-wide (via `RuntimeReaderSecurity.Secured`), but holds only
 *    USER-depth read on the owned `project`, so a project row is invisible to the reader until it is shared;
 *  - the secured `person.salary` is released only to the owner, by assigning the `Compensation` field profile to the owner
 *    (a secured field without a profile granting read is nonexistent to everyone else);
 *  - the `assignment` edge concept takes no privileges: it is visible only when both endpoints are, so it stays hidden from
 *    the reader while the project is unshared (no securing mechanism is invented for it).
 */
export class RicherFixtureAccessControlPlan
{
    private static readonly MissingSecuredField = 'the environment security catalog declares no secured field: '
    private static readonly MissingProfile = 'the environment security catalog has no profile granting read on: '
    private static readonly MissingConcept = 'the deployed concept is absent from the environment security catalog: '
    private static readonly FieldSeparator = '.'

    public static Build(current: SecurityModelDto | undefined, catalog: SecurityCatalogDto, who: AccessControlAcceptancePrincipals): SecurityModelDto
    {
        const C = RicherFixtureAccessControlPlan
        const B = AcceptanceAppBuilder
        const field = B.PersonConcept + C.FieldSeparator + B.SalaryField
        if (!catalog.securedFields.some(f => f.concept === B.PersonConcept && f.field === B.SalaryField))
        {
            throw new Error(C.MissingSecuredField + field)
        }
        const profile = catalog.profiles.find(p => p.name.endsWith(B.ProfileName) && p.defaults.some(d => d.concept === B.PersonConcept && d.field === B.SalaryField && d.read))
        if (profile === undefined)
        {
            throw new Error(C.MissingProfile + field)
        }
        const { resolved, missing } = RuntimeReaderSecurity.Resolve(catalog, [B.TaskConcept, B.PersonConcept, B.ProjectConcept])
        if (missing.length > 0)
        {
            throw new Error(C.MissingConcept + missing.join(', '))
        }
        const [task, person, project] = resolved as [string, string, string]
        const base = AccessControlAcceptancePlan.Build(current, catalog, B.TaskConcept, who)
        // Secured replaces every Reader/read override, so the organization-wide ones are re-stated here (task + person only).
        const widened = RuntimeReaderSecurity.Secured(base, who.Owner, [who.Reader], [task, person])
        return {
            ...widened,
            roleOverrides: [
                ...widened.roleOverrides.filter(o => !(o.role === BaseRole.Reader && o.concept === project && o.action === PrivilegeAction.Read)),
                { role: BaseRole.Reader, concept: project, action: PrivilegeAction.Read, level: AccessLevel.User },
            ],
            profileAssignments: [
                ...widened.profileAssignments.filter(a => a.profile !== profile.name),
                { profile: profile.name, principalIds: [who.Owner], teamIds: [] },
            ],
        }
    }
}
