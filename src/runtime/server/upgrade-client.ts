import type { CypherAppDeployParamsDto, SecurityChangesDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import type { RoleOverrideDto } from '../wire/wire-types.js'
import type { IDeployClient } from './deploy-client.js'
import type { ILoopEnvironments } from './loop-environments.js'

/** What an environment's security config looks like after an upgrade. */
export interface UpgradeOutcome
{
    RoleOverrides: RoleOverrideDto[]
    Changes: SecurityChangesDto[]
}

/** Upgrades an app by redeploying a bumped version, then reads back the security config so survival can be asserted. */
export class UpgradeClient
{
    public constructor(
        private readonly deploy: IDeployClient,
        private readonly environments: ILoopEnvironments)
    {
    }

    public async Upgrade(env: string, params: CypherAppDeployParamsDto, newVersion: string): Promise<UpgradeOutcome>
    {
        await this.deploy.Deploy(env, { ...params, appVersion: newVersion })
        const model = await this.environments.AdminGetSecurityModel(env)
        const changes = await this.environments.AdminListSecurityChanges(env)
        return { RoleOverrides: model?.roleOverrides ?? [], Changes: changes }
    }
}
