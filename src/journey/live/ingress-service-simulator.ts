import { ProcessResult, type IProcessRunner } from './process-runner.js'

/** What Simulate changed: the Service's type before, and whether it had to be switched to LoadBalancer. */
export class IngressServiceChange
{
    public constructor(public readonly OriginalType: string, public readonly TypeSwitched: boolean)
    {
    }
}

/**
 * Simulates a cloud load balancer re-provision on the proof cluster: sets the `ingress-nginx-controller` Service's
 * `status.loadBalancer.ingress` through the status subresource (a kind cluster has no load balancer), and undoes it.
 * Only ever the one context it is given (the proof cluster's), as argument vectors, no shell.
 */
export class IngressServiceSimulator
{
    private static readonly Kubectl = 'kubectl'
    private static readonly ContextFlag = '--context'
    private static readonly NamespaceFlag = '--namespace'
    private static readonly Namespace = 'ingress-nginx'
    private static readonly PatchVerb = 'patch'
    private static readonly GetVerb = 'get'
    private static readonly ServiceKind = 'svc'
    private static readonly ServiceName = 'ingress-nginx-controller'
    private static readonly StatusFlag = '--subresource=status'
    private static readonly MergeFlag = '--type=merge'
    private static readonly PatchFlag = '-p'
    private static readonly OutputFlag = '-o'
    private static readonly TypePath = 'jsonpath={.spec.type}'
    private static readonly LoadBalancer = 'LoadBalancer'
    private static readonly ClearStatus = '{"status":{"loadBalancer":{"ingress":null}}}'
    private static readonly TimeoutMs = 30_000
    private static readonly GetFailed = 'reading the ingress Service type failed with code '
    private static readonly StatusFailed = 'setting the ingress Service status failed with code '
    private static readonly TypeFailed = 'changing the ingress Service type failed with code '
    private static readonly ClearFailed = 'clearing the ingress Service status failed with code '
    private static readonly Detail = ': '
    private static readonly RestoreFailed = 'restoring the ingress Service failed: '
    private static readonly FailureSeparator = '; '

    public constructor(private readonly runner: IProcessRunner, private readonly kubeContext: string)
    {
    }

    /** Sets the status to `address`; when the API server refuses it on a non-LoadBalancer Service, switches the type first and retries. */
    public async Simulate(address: string): Promise<IngressServiceChange>
    {
        const S = IngressServiceSimulator
        const read = await this.Kubectl([S.GetVerb, S.ServiceKind, S.ServiceName, S.OutputFlag, S.TypePath])
        if (!read.Ok)
        {
            throw new Error(S.GetFailed + read.Code + S.Detail + read.Stderr.trim())
        }
        const original = read.Stdout.trim()
        const status = JSON.stringify({ status: { loadBalancer: { ingress: [{ ip: address }] } } })
        const first = await this.PatchStatus(status)
        if (first.Ok)
        {
            return new IngressServiceChange(original, false)
        }
        if (original === S.LoadBalancer)
        {
            throw new Error(S.StatusFailed + first.Code + S.Detail + first.Stderr.trim())
        }
        await this.PatchType(S.LoadBalancer)
        const retry = await this.PatchStatus(status)
        if (!retry.Ok)
        {
            // Nothing was recorded for the caller yet: put the type back here.
            await this.PatchType(original).catch(() => undefined)
            throw new Error(S.StatusFailed + retry.Code + S.Detail + retry.Stderr.trim())
        }
        return new IngressServiceChange(original, true)
    }

    /** Clears the status, then puts back `switchedFrom` (the original type) when Simulate had to switch it; both are tried, every failure reported. */
    public async Restore(switchedFrom: string | undefined): Promise<void>
    {
        const S = IngressServiceSimulator
        const failures: string[] = []
        const cleared = await this.PatchStatus(S.ClearStatus)
        if (!cleared.Ok)
        {
            failures.push(S.ClearFailed + cleared.Code + S.Detail + cleared.Stderr.trim())
        }
        if (switchedFrom !== undefined)
        {
            try
            {
                await this.PatchType(switchedFrom)
            }
            catch (error)
            {
                failures.push(error instanceof Error ? error.message : String(error))
            }
        }
        if (failures.length > 0)
        {
            throw new Error(S.RestoreFailed + failures.join(S.FailureSeparator))
        }
    }

    private PatchStatus(patch: string): Promise<ProcessResult>
    {
        const S = IngressServiceSimulator
        return this.Kubectl([S.PatchVerb, S.ServiceKind, S.ServiceName, S.StatusFlag, S.MergeFlag, S.PatchFlag, patch])
    }

    private async PatchType(type: string): Promise<void>
    {
        const S = IngressServiceSimulator
        const result = await this.Kubectl([S.PatchVerb, S.ServiceKind, S.ServiceName, S.MergeFlag, S.PatchFlag, JSON.stringify({ spec: { type } })])
        if (!result.Ok)
        {
            throw new Error(S.TypeFailed + result.Code + S.Detail + result.Stderr.trim())
        }
    }

    private Kubectl(verbArgs: readonly string[]): Promise<ProcessResult>
    {
        const S = IngressServiceSimulator
        return this.runner.Run(S.Kubectl, [S.ContextFlag, this.kubeContext, S.NamespaceFlag, S.Namespace, ...verbArgs], S.TimeoutMs)
    }
}
