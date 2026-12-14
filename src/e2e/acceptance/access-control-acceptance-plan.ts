import type { SecurityCatalogDto, SecurityModelDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import { BaseRole } from '@pragmatic-tech-ai/pragmatic-identity'
import { Sp1AccessControlPlan } from './sp1-access-control-plan.js'

/** The principals the access-control acceptance places in the model. */
export interface AccessControlAcceptancePrincipals
{
    Owner: string
    Reader: string
    /** Joins the manual team through its roster. */
    ManualMember: string
    /** Reaches the synced team only through an injected IdP group. */
    SyncedMember: string
}

/**
 * Shapes the access-control acceptance's tier-1 model on top of the sp1 owner/reader model: a business-unit tree two levels deep,
 * a manual team (roster) and a synced team (IdP group), each holding the Reader role so team membership alone drives access.
 */
export class AccessControlAcceptancePlan
{
    public static readonly ChildUnitId = 'acceptance-unit'
    public static readonly ChildUnitName = 'Acceptance unit'
    public static readonly ManualTeamId = 'acceptance-manual-team'
    public static readonly ManualTeamName = 'Acceptance manual team'
    public static readonly SyncedTeamId = 'acceptance-synced-team'
    public static readonly SyncedTeamName = 'Acceptance synced team'
    public static readonly IdpGroup = 'acceptance-idp-group'

    public static Build(current: SecurityModelDto | undefined, catalog: SecurityCatalogDto, concept: string, who: AccessControlAcceptancePrincipals): SecurityModelDto
    {
        const C = AccessControlAcceptancePlan
        const base = Sp1AccessControlPlan.Build(current, catalog, concept, who.Owner, who.Reader)
        const root = (base.businessUnits.find(u => u.parent === undefined) ?? base.businessUnits[0]!).id
        const placed = [who.ManualMember, who.SyncedMember]
        return {
            ...base,
            businessUnits: [...base.businessUnits.filter(u => u.id !== C.ChildUnitId), { id: C.ChildUnitId, name: C.ChildUnitName, parent: root }],
            users: [...base.users.filter(u => !placed.includes(u.principalId)), ...placed.map(principalId => ({ principalId, businessUnitId: C.ChildUnitId }))],
            teams: [
                ...base.teams.filter(t => t.id !== C.ManualTeamId && t.id !== C.SyncedTeamId),
                { id: C.ManualTeamId, name: C.ManualTeamName, businessUnitId: C.ChildUnitId, idpGroups: [], manualMembers: [who.ManualMember] },
                { id: C.SyncedTeamId, name: C.SyncedTeamName, businessUnitId: C.ChildUnitId, idpGroups: [C.IdpGroup], manualMembers: [] },
            ],
            roleAssignments: base.roleAssignments.map(a => a.role === BaseRole.Reader
                ? { ...a, teamIds: [...new Set([...a.teamIds, C.ManualTeamId, C.SyncedTeamId])] }
                : a),
        }
    }
}
