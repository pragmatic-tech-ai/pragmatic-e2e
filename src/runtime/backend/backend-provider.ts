import type { Credentials } from '../client/credentials.js'
import type { EnvironmentHandle } from '../client/environment-handle.js'

/** What a backend yields: where the environment is and how to sign in to it (the same shape for every backend). */
export interface BackendEnvironment
{
    handle: EnvironmentHandle
    creds: Credentials
}

/** A run-time selectable backend the server and client runtimes drive identically. */
export interface IBackendProvider
{
    Provision(): Promise<BackendEnvironment>
    /** Removes only what this provider created; never tears down a standing hive. */
    Teardown(): Promise<void>
}
