import type { InjectSyncedGroupParams } from '../wire/wire-types.js'
import { LoopApiAnswers, type ILoopApi } from './loop-api.js'

/** What the access-control acceptance needs to simulate an external IdP directory sync: set a group's membership on an environment. */
export interface ISyncedGroupClient
{
    /**
     * Makes `members` the full injected membership of the IdP group `group` in `env` (the tenant owner, Admin-gated; an empty list
     * removes the group). A team linked to the group via `idpGroups` then takes them as Synced members, so the roles assigned to
     * that team apply to them. Resolves once the environment acknowledged it; the change is live immediately.
     *
     * ENVIRONMENT-WIDE EFFECT: injected groups are only honoured on an authoritative IdP directory, so once ANY group is injected
     * the environment's directory counts as authoritative and claim-based (sign-in group) team membership stops applying to EVERY
     * team in that environment, not just the injected group's team. Tests that mix claim-based and injected groups must inject.
     */
    Inject(env: string, group: string, members: readonly string[]): Promise<void>
}

/**
 * The synced-group injection over the tenant API, as the tenant owner:
 * `PUT /tenant-api/environments/:name/admin/synced-groups`.
 */
export class SyncedGroupClient implements ISyncedGroupClient
{
    private static readonly EnvironmentsPath = '/tenant-api/environments/'
    private static readonly SyncedGroupsSegment = '/admin/synced-groups'
    private static readonly MethodPut = 'PUT'
    private static readonly OpInject = 'synced group inject'

    public constructor(private readonly owner: ILoopApi)
    {
    }

    public async Inject(env: string, group: string, members: readonly string[]): Promise<void>
    {
        const C = SyncedGroupClient
        const body: InjectSyncedGroupParams = { group, members: [...members] }
        LoopApiAnswers.Require(await this.owner.Call(C.MethodPut, C.EnvironmentsPath + encodeURIComponent(env) + C.SyncedGroupsSegment, body), C.OpInject)
    }
}
