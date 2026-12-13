import type { IBackendProvider } from './backend-provider.js'
import { KindStackBackend } from './kind-stack-backend.js'
import { StandingHiveBackend } from './standing-hive-backend.js'

export enum BackendKind
{
    Kind = 'kind',
    Standing = 'standing',
}

/** Chooses the backend by `E2E_BACKEND` (default `kind`). */
export class BackendSelector
{
    public static readonly EnvVar = 'E2E_BACKEND'
    private static readonly UnknownPrefix = 'unknown E2E_BACKEND (expected kind|standing): '

    public static SelectBackend(env: NodeJS.ProcessEnv): IBackendProvider
    {
        const raw = env[BackendSelector.EnvVar]?.trim().toLowerCase() ?? ''
        switch (raw === '' ? BackendKind.Kind : raw)
        {
            case BackendKind.Kind:
                return new KindStackBackend()
            case BackendKind.Standing:
                return new StandingHiveBackend(env)
            default:
                throw new Error(BackendSelector.UnknownPrefix + raw)
        }
    }
}
