import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { CypherAppDeployParamsDto, SecurityChangesDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import { UpgradeClient } from '../server/upgrade-client.js'
import type { IDeployClient } from '../server/deploy-client.js'
import type { ILoopEnvironments } from '../server/loop-environments.js'
import type { RoleOverrideDto, SecurityModelDto } from '../wire/wire-types.js'

class T
{
    public static readonly Env = 'acme-run'
    public static readonly V1 = '1.0.0'
    public static readonly V2 = '1.1.0'
    public static readonly Override = { role: 'Reader' } as unknown as RoleOverrideDto
    public static readonly Change = { id: 'c1' } as unknown as SecurityChangesDto
}

class Rig
{
    public readonly Deployed: { env: string; params: CypherAppDeployParamsDto }[] = []
    public readonly Model: SecurityModelDto = { businessUnits: [], users: [], teams: [], roleAssignments: [], profileAssignments: [], roleOverrides: [T.Override], profileOverrides: [] }
    public readonly Changes: SecurityChangesDto[] = [T.Change]
    public HasModel = true

    public Client(): UpgradeClient
    {
        const deploy: IDeployClient = { Deploy: async (env, params) => { this.Deployed.push({ env, params }) } }
        const envs = {
            AdminGetSecurityModel: async () => (this.HasModel ? this.Model : undefined),
            AdminListSecurityChanges: async () => this.Changes,
        } as unknown as ILoopEnvironments
        return new UpgradeClient(deploy, envs)
    }
}

describe('UpgradeClient', () =>
{
    const v1 = { appName: 'acme', appVersion: T.V1, packages: [], uiBundle: [], manifest: {} } as unknown as CypherAppDeployParamsDto

    it('redeploys the bumped version and reads back the surviving overrides and changes', async () =>
    {
        const rig = new Rig()
        const outcome = await rig.Client().Upgrade(T.Env, v1, T.V2)
        assert.equal(rig.Deployed.length, 1)
        assert.equal(rig.Deployed[0].env, T.Env)
        assert.equal(rig.Deployed[0].params.appVersion, T.V2)
        assert.equal(rig.Deployed[0].params.appName, 'acme')
        assert.equal(v1.appVersion, T.V1)
        assert.deepEqual(outcome.RoleOverrides, [T.Override])
        assert.deepEqual(outcome.Changes, [T.Change])
    })

    it('reports no overrides when the environment has no security model', async () =>
    {
        const rig = new Rig()
        rig.HasModel = false
        const outcome = await rig.Client().Upgrade(T.Env, v1, T.V2)
        assert.deepEqual(outcome.RoleOverrides, [])
    })
})
