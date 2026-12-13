import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { SecurityChangesDto, TeamMemberDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import { TenantApiLoopEnvironments } from '../server/loop-environments.js'
import type { ILoopApi } from '../server/loop-api.js'
import type { ApiAnswer } from '../wire/wire-types.js'

class T
{
    public static readonly Env = 'acme run'
    public static readonly Team = 'team/ops'
    public static readonly MembersPath = '/tenant-api/environments/acme%20run/admin/team-members/team%2Fops'
    public static readonly ChangesPath = '/tenant-api/environments/acme%20run/admin/security-changes'
    public static readonly Members = [{ principalId: 'p1', origin: 'manual' }, { principalId: 'p2', origin: 'synced' }] as unknown as TeamMemberDto[]
    public static readonly Changes = [{ at: '2026-12-14T00:00:00Z', delivery: 'app', version: '1' }] as unknown as SecurityChangesDto[]
}

class Rig
{
    public readonly Calls: { method: string; path: string }[] = []
    public Status = 200
    public Body: unknown = undefined

    public Environments(): TenantApiLoopEnvironments
    {
        const owner: ILoopApi = {
            Call: async (method: string, path: string): Promise<ApiAnswer> =>
            {
                this.Calls.push({ method, path })
                return { status: this.Status, body: this.Body } as ApiAnswer
            },
        }
        return new TenantApiLoopEnvironments(owner)
    }
}

describe('TenantApiLoopEnvironments admin reads', () =>
{
    it('lists team members over GET admin/team-members/:team', async () =>
    {
        const rig = new Rig()
        rig.Body = T.Members
        const result = await rig.Environments().AdminListTeamMembers(T.Env, T.Team)
        assert.deepEqual(rig.Calls, [{ method: 'GET', path: T.MembersPath }])
        assert.deepEqual(result, T.Members)
    })

    it('lists security changes over GET admin/security-changes', async () =>
    {
        const rig = new Rig()
        rig.Body = T.Changes
        const result = await rig.Environments().AdminListSecurityChanges(T.Env)
        assert.deepEqual(rig.Calls, [{ method: 'GET', path: T.ChangesPath }])
        assert.deepEqual(result, T.Changes)
    })

    it('throws on a non-2xx answer and on a missing body', async () =>
    {
        const rig = new Rig()
        rig.Status = 500
        await assert.rejects(() => rig.Environments().AdminListTeamMembers(T.Env, T.Team))
        rig.Status = 200
        rig.Body = undefined
        await assert.rejects(() => rig.Environments().AdminListSecurityChanges(T.Env), /without a body/)
    })
})
