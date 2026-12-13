import { ReleaseApp } from '@pragmatic-tech-ai/pragmatic-release-toolkit'

/**
 * The local docker image names of the platform's dev images, as the dev cluster and the live-loop stack load them into
 * kind: each app `pragmatic-<app>:dev`, the env server `pragmatic-env-server:dev` (the name the environment workloads
 * run) and Postgres `pragmatic-postgres:local`.
 */
export class DevImageNames
{
    /** The env server's dev image. */
    public static readonly EnvServerImage = 'pragmatic-env-server:dev'
    /** The locally built pragmatic-postgres. */
    public static readonly PostgresImage = 'pragmatic-postgres:local'
    private static readonly DevTagSuffix = ':dev'

    /** The dev image of `app`. */
    public static Of(app: ReleaseApp): string
    {
        switch (app)
        {
            case ReleaseApp.EnvServer:
                return DevImageNames.EnvServerImage
            case ReleaseApp.Postgres:
                return DevImageNames.PostgresImage
            default:
                return app + DevImageNames.DevTagSuffix
        }
    }
}
