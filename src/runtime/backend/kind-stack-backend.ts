import { Credentials } from '../client/credentials.js'
import { EnvironmentHandle } from '../client/environment-handle.js'
import { dirname } from 'node:path'
import { PortForwardLoopReach } from '../../live-loop/loop-stack-adapters.js'
import type { IEnvironmentReach } from '../scenario.js'
import type { BackendEnvironment, IBackendProvider } from './backend-provider.js'

/** The slice of the live-loop descriptor (`LiveLoopStackDescriptor`) this backend maps; addresses and secret FILE paths only. */
export interface KindStackDescriptor
{
    platformAddress: string
    tenantPlaneOrigin: string
    ownerEmail: string
    ownerPasswordFile: string
    /** The placement's kube context; the per-environment reach port-forwards through it. */
    kubeContext: string
    idpCaFile: string
    realmIssuer?: string
    desktopCaFile?: string
}

/** The seam over the existing live-loop kind/helm stack: bring it up, read its descriptor, tear it down. */
export interface IKindStack
{
    Up(): Promise<void>
    ReadDescriptor(): Promise<KindStackDescriptor>
    Down(): Promise<void>
}

/**
 * Production adapter over `src/live-loop/live-loop-stack.ts` (`LiveLoopStack.Up` / `ReadDescriptor` / `Down`). The module
 * is imported lazily so merely selecting a backend never loads the stack's dependencies.
 * integration-wired at checkpoint: exercised only by the controller's live provision, never by unit tests.
 */
export class LiveLoopKindStack implements IKindStack
{
    private static readonly StackModule = '../../live-loop/live-loop-stack.js'
    /** Realm sign-in, so the descriptor carries `realmIssuer` and `desktopCaFile` (what the client runtime needs). */
    private static readonly RealmSignIn = 'realm'

    public async Up(): Promise<void>
    {
        const mod = await this.Load()
        await new mod.LiveLoopStack().Up(LiveLoopKindStack.RealmSignIn)
    }

    public async ReadDescriptor(): Promise<KindStackDescriptor>
    {
        const mod = await this.Load()
        return mod.LiveLoopStack.ReadDescriptor()
    }

    public async Down(): Promise<void>
    {
        const mod = await this.Load()
        await new mod.LiveLoopStack().Down()
    }

    private async Load(): Promise<LiveLoopStackModule>
    {
        return await import(LiveLoopKindStack.StackModule) as LiveLoopStackModule
    }
}

interface LiveLoopStackModule
{
    LiveLoopStack: {
        new (): { Up(signIn: string): Promise<void>; Down(): Promise<void> }
        ReadDescriptor(): KindStackDescriptor
    }
}

/** Brings up the live-loop kind stack and maps its descriptor to the handle + credentials the runtimes drive. */
export class KindStackBackend implements IBackendProvider
{
    private static readonly DefaultEnvironmentName = 'e2e'
    private static readonly NoRealmMessage = 'the kind stack descriptor names no realm issuer (up must run with realm sign-in)'

    public constructor(
        private readonly stack: IKindStack = new LiveLoopKindStack(),
        private readonly environmentName: string = KindStackBackend.DefaultEnvironmentName)
    {
    }

    public async Provision(): Promise<BackendEnvironment>
    {
        await this.stack.Up()
        const d = await this.stack.ReadDescriptor()
        if (d.realmIssuer === undefined)
        {
            throw new Error(KindStackBackend.NoRealmMessage)
        }
        return {
            handle: new EnvironmentHandle(this.environmentName, d.tenantPlaneOrigin, d.realmIssuer, d.platformAddress),
            creds: new Credentials(d.ownerEmail, d.ownerPasswordFile, d.desktopCaFile ?? d.idpCaFile),
        }
    }

    public async Teardown(): Promise<void>
    {
        await this.stack.Down()
    }

    /** The per-environment reach over the running stack: port-forwards via the descriptor's kube context, recording beside the owner password file. */
    public async ReadReach(): Promise<IEnvironmentReach>
    {
        const d = await this.stack.ReadDescriptor()
        return new PortForwardLoopReach(d.kubeContext, dirname(d.ownerPasswordFile))
    }
}
