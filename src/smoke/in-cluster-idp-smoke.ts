/**
 * GATED real-cluster PROBE smoke for a per-tenant in-cluster IdP. NOT part of `tsx --test`.
 *
 * Probe-only (migrate-and-retire ruling): it no longer constructs the IdP workload in-process (the former
 * InClusterIdpDriver + K8sManifestBuilder apply was the subject under test and belongs to pragmatic-platform-admin; see
 * retired-to-console-repo.md). It probes an ALREADY-RUNNING per-tenant IdP on the smoke cluster (see SmokeCluster) with
 * e2e-owned kubectl calls, selected by E2E_IDP_TENANT_ID (default `icc-idp`):
 *
 *   npx tsx src/smoke/in-cluster-idp-smoke.ts
 *
 * Probes: the IdP namespace exists and is Active; its pods are Running; the per-tenant TLS Secret carries exactly
 * server.crt/server.key/ca.crt (never ca.key); and, over the CA read from that Secret only (rejectUnauthorized, SNI = the
 * Service-DNS host), the port-forwarded realm serves OIDC discovery and the jwks_uri returns keys.
 *
 * Named skips (no e2e backend bring-up API / no admin-token inspection endpoint): EnsureRunning bring-up, admin API token
 * gating, second-EnsureRunning idempotency, namespace-delete teardown.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { SmokeCluster } from './smoke-cluster.js'
import { request } from 'node:https'
import { fileURLToPath } from 'node:url'
import { RealmIssuer } from '@pragmatic-tech-ai/pragmatic-identity'
import { KubectlError, NodeExecFile } from '@pragmatic-tech-ai/pragmatic-kube'

interface HttpsResponse
{
    status: number
    body: string
}

export class InClusterIdpSmoke
{
    private static readonly Context = SmokeCluster.Context()
    private static readonly TenantEnv = 'E2E_IDP_TENANT_ID'
    private static readonly DefaultTenantId = 'icc-idp'
    /** Mirrors the per-tenant IdP workload naming: namespace/service `pragmatic-idp-<tenant>`, TLS Secret `<name>-tls`. */
    private static readonly IdpNamePrefix = 'pragmatic-idp-'
    private static readonly TlsSecretSuffix = '-tls'
    private static readonly DnsSuffix = 'svc.cluster.local'
    private static readonly Kubectl = 'kubectl'
    private static readonly ContextFlag = '--context'
    private static readonly NamespaceFlag = '-n'
    private static readonly OutputFlag = '-o'
    private static readonly PhaseJsonPath = 'jsonpath={.status.phase}'
    private static readonly PodPhasesJsonPath = 'jsonpath={.items[*].status.phase}'
    private static readonly CaJsonPath = 'jsonpath={.data.ca\\.crt}'
    private static readonly ActivePhase = 'Active'
    private static readonly RunningPhase = 'Running'
    private static readonly WideOutput = 'wide'
    private static readonly TailFlag = '--tail=60'
    private static readonly PortForwardVerb = 'port-forward'
    private static readonly GetVerb = 'get'
    private static readonly NamespaceKind = 'namespace'
    private static readonly LogsVerb = 'logs'
    private static readonly DescribeVerb = 'describe'
    private static readonly PodsKind = 'pods'
    private static readonly DeployPrefix = 'deployment/'
    private static readonly ServicePrefix = 'service/'
    private static readonly AutoLocalPort = ':'
    private static readonly ServicePort = 9443
    private static readonly ForwardingPattern = /127\.0\.0\.1:(\d+)/
    private static readonly NotFoundWord = 'NotFound'
    private static readonly DataEvent = 'data'
    private static readonly ErrorEvent = 'error'
    private static readonly ExitEvent = 'exit'
    private static readonly EndEvent = 'end'
    private static readonly TimeoutEvent = 'timeout'
    private static readonly Utf8 = 'utf8'
    private static readonly Base64 = 'base64'
    private static readonly SecretKind = 'secret'
    private static readonly DataJsonPath = 'jsonpath={.data}'
    private static readonly ExpectedTlsKeys = ['ca.crt', 'server.crt', 'server.key']
    private static readonly CaKeyName = 'ca.key'
    private static readonly SigTerm = 'SIGTERM'
    private static readonly LoopbackHost = '127.0.0.1'
    private static readonly ForwardTimeoutMs = 30000
    private static readonly RequestTimeoutMs = 10000
    private static readonly Attempts = 20
    private static readonly IntervalMs = 1000
    private static readonly StatusOk = 200
    private static readonly PassTag = 'PASS '
    private static readonly FailTag = 'FAIL '
    private static readonly SkipTag = 'SKIP '
    private static readonly DetailSep = ' -- '
    private static readonly OverallPass = 'OVERALL PASS'
    private static readonly OverallFail = 'OVERALL FAIL'
    private static readonly CrashPrefix = 'smoke crashed: '
    private static readonly DiagHeader = 'DIAG '
    private static readonly ForwardTimeoutMessage = 'port-forward did not report a local port in time'
    private static readonly ForwardExitedMessage = 'port-forward exited before reporting a local port'
    private static readonly EmptyString = ''
    private static readonly Space = ' '
    private static readonly Comma = ','
    private static readonly KeysTag = 'keys='
    private static readonly MissingTag = ' missing='
    private static readonly StatusTag = 'status='
    private static readonly PhaseTag = 'phase='
    private static readonly PhasesTag = 'pods='
    private static readonly NoJwksUri = 'no jwks_uri'
    private static readonly MethodGet = 'GET'
    private static readonly HostHeader = 'Host'
    /** Only the path of the realm's discovery URL is used (the request goes to the forwarded port). */
    private static readonly LocalOrigin = 'https://localhost'
    private static readonly JwksUriField = 'jwks_uri'
    private static readonly Fields = ['issuer', 'authorization_endpoint', 'token_endpoint', 'jwks_uri']
    private static readonly JwksKeysField = 'keys'
    private static readonly Labels = {
        Namespace: 'idp: IdP namespace exists and is Active',
        Pods: 'idp: IdP pods are all Running',
        TlsSecret: 'idp: applied TLS Secret carries exactly server.crt/server.key/ca.crt and no ca.key',
        Discovery: 'idp: OIDC discovery over the Secret CA exposes issuer/authorization/token/jwks_uri',
        Jwks: 'idp: jwks_uri returns at least one key',
    }
    private static readonly Skips = [
        'idp: EnsureRunning applies seed Secrets + workload and rollout reaches Ready -- needs an e2e backend IdP bring-up API (in-process driver retired to pragmatic-platform-admin)',
        'idp: admin API rejects a bad token / accepts the seeded token -- needs an admin-token inspection endpoint',
        'idp: second EnsureRunning is idempotent -- needs an e2e backend IdP bring-up API',
        'idp: namespace delete removes the IdP namespace -- the probe does not own the IdP lifecycle (no bring-up API)',
    ]

    private failed = false

    public static async Main(): Promise<void>
    {
        const ok = await new InClusterIdpSmoke().Run()
        console.log(ok ? InClusterIdpSmoke.OverallPass : InClusterIdpSmoke.OverallFail)
        process.exit(ok ? 0 : 1)
    }

    public async Run(): Promise<boolean>
    {
        const S = InClusterIdpSmoke
        const tenantId = process.env[S.TenantEnv] ?? S.DefaultTenantId
        const namespace = S.IdpNamePrefix + tenantId
        let forward: ChildProcess | undefined
        try
        {
            const phase = await this.NamespacePhase(namespace)
            this.Expect(S.Labels.Namespace, phase === S.ActivePhase, S.PhaseTag + String(phase))
            const pods = (await this.Kubectl(S.GetVerb, S.PodsKind, S.NamespaceFlag, namespace, S.OutputFlag, S.PodPhasesJsonPath)).trim().split(S.Space).filter(p => p !== S.EmptyString)
            this.Expect(S.Labels.Pods, pods.length > 0 && pods.every(p => p === S.RunningPhase), S.PhasesTag + pods.join(S.Comma))
            await this.CheckTlsSecret(namespace)
            const ca = Buffer.from((await this.Kubectl(S.GetVerb, S.SecretKind, namespace + S.TlsSecretSuffix, S.NamespaceFlag, namespace, S.OutputFlag, S.CaJsonPath)).trim(), S.Base64)
            forward = this.StartForward(namespace)
            const port = await S.LocalPortOf(forward)
            const host = namespace + '.' + namespace + '.' + S.DnsSuffix
            const discovery = await this.Retry(() => S.Https(port, host, ca, S.MethodGet, new URL(RealmIssuer.DiscoveryOf(S.LocalOrigin, tenantId)).pathname), r => r.status !== 0)
            const doc = S.ParseObject(discovery.body)
            const missing = S.Fields.filter(f => typeof doc?.[f] !== 'string')
            this.Expect(S.Labels.Discovery, discovery.status === S.StatusOk && doc !== undefined && missing.length === 0, S.StatusDetail(discovery) + S.MissingTag + missing.join(S.Comma))
            const uri = doc?.[S.JwksUriField]
            const jwks = typeof uri === 'string' ? await S.Https(port, host, ca, S.MethodGet, new URL(uri).pathname) : undefined
            const keys = S.ParseObject(jwks?.body ?? S.EmptyString)?.[S.JwksKeysField]
            this.Expect(S.Labels.Jwks, Array.isArray(keys) && keys.length > 0, jwks === undefined ? S.NoJwksUri : S.StatusDetail(jwks))
            for (const skip of S.Skips)
            {
                console.log(S.SkipTag + skip)
            }
        }
        catch (err)
        {
            this.failed = true
            console.log(S.CrashPrefix + KubectlError.Redact(err instanceof Error ? err.message : String(err)))
            await this.Diagnose(namespace)
        }
        finally
        {
            forward?.kill(S.SigTerm)
        }
        return !this.failed
    }

    private async Kubectl(...args: string[]): Promise<string>
    {
        const S = InClusterIdpSmoke
        const out = await new NodeExecFile().Run(S.Kubectl, [S.ContextFlag, S.Context, ...args])
        return out.stdout
    }

    /** The namespace's phase, or undefined when it does not exist. */
    private async NamespacePhase(namespace: string): Promise<string | undefined>
    {
        const S = InClusterIdpSmoke
        try
        {
            return (await this.Kubectl(S.GetVerb, S.NamespaceKind, namespace, S.OutputFlag, S.PhaseJsonPath)).trim()
        }
        catch (e)
        {
            if (String((e as { stderr?: unknown }).stderr ?? S.EmptyString).includes(S.NotFoundWord))
            {
                return undefined
            }
            throw e
        }
    }

    /** Reads the applied per-tenant TLS Secret back from the cluster and checks its key set (names only; values are never printed). */
    private async CheckTlsSecret(namespace: string): Promise<void>
    {
        const S = InClusterIdpSmoke
        const out = await this.Kubectl(S.NamespaceFlag, namespace, S.GetVerb, S.SecretKind, namespace + S.TlsSecretSuffix, S.OutputFlag, S.DataJsonPath)
        const keys = Object.keys(S.ParseObject(out) ?? {}).sort()
        this.Expect(S.Labels.TlsSecret, keys.join(S.Comma) === S.ExpectedTlsKeys.join(S.Comma) && !keys.includes(S.CaKeyName), S.KeysTag + keys.join(S.Comma))
    }

    private StartForward(namespace: string): ChildProcess
    {
        const S = InClusterIdpSmoke
        return spawn(S.Kubectl, [S.ContextFlag, S.Context, S.NamespaceFlag, namespace, S.PortForwardVerb, S.ServicePrefix + namespace, S.AutoLocalPort + String(S.ServicePort)])
    }

    private static LocalPortOf(forward: ChildProcess): Promise<number>
    {
        const S = InClusterIdpSmoke
        return new Promise<number>((resolve, reject) =>
        {
            const timer = setTimeout(() => reject(new Error(S.ForwardTimeoutMessage)), S.ForwardTimeoutMs)
            forward.stdout?.setEncoding(S.Utf8)
            forward.stdout?.on(S.DataEvent, (chunk: string) =>
            {
                const match = S.ForwardingPattern.exec(chunk)
                if (match !== null)
                {
                    clearTimeout(timer)
                    resolve(Number(match[1]))
                }
            })
            forward.on(S.ErrorEvent, err =>
            {
                clearTimeout(timer)
                reject(err)
            })
            forward.on(S.ExitEvent, () =>
            {
                clearTimeout(timer)
                reject(new Error(S.ForwardExitedMessage))
            })
        })
    }

    /** One HTTPS request through the tunnel: TCP to loopback, TLS verified against the seeded CA with SNI/Host = the Service-DNS host. status 0 = transport failure. */
    private static Https(port: number, host: string, ca: Buffer, method: string, path: string): Promise<HttpsResponse>
    {
        const S = InClusterIdpSmoke
        return new Promise<HttpsResponse>(resolve =>
        {
            const headers: Record<string, string> = { [S.HostHeader]: host + ':' + String(S.ServicePort) }
            const req = request({ host: S.LoopbackHost, port, servername: host, method, path, ca, rejectUnauthorized: true, headers, timeout: S.RequestTimeoutMs }, res =>
            {
                const chunks: Buffer[] = []
                res.on(S.DataEvent, (c: Buffer) => chunks.push(c))
                res.on(S.EndEvent, () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString(S.Utf8) }))
            })
            req.on(S.TimeoutEvent, () => req.destroy())
            req.on(S.ErrorEvent, err => resolve({ status: 0, body: err.message }))
            req.end()
        })
    }

    private async Retry(fn: () => Promise<HttpsResponse>, done: (r: HttpsResponse) => boolean): Promise<HttpsResponse>
    {
        const S = InClusterIdpSmoke
        let last = await fn()
        for (let i = 1; i < S.Attempts && !done(last); i++)
        {
            await new Promise<void>(r => setTimeout(r, S.IntervalMs))
            last = await fn()
        }
        return last
    }

    private static ParseObject(text: string): Record<string, unknown> | undefined
    {
        try
        {
            const parsed: unknown = JSON.parse(text)
            return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : undefined
        }
        catch
        {
            return undefined
        }
    }

    private static StatusDetail(r: HttpsResponse): string
    {
        const S = InClusterIdpSmoke
        return S.StatusTag + String(r.status) + (r.status === 0 ? S.Space + r.body : S.EmptyString)
    }

    /** On failure, dumps pod listing + description + logs (redacted) so an environmental blocker is recorded exactly. */
    /** On failure, dumps pod listing + description + logs (redacted) so an environmental blocker is recorded exactly. */
    private async Diagnose(namespace: string): Promise<void>
    {
        const S = InClusterIdpSmoke
        const exec = new NodeExecFile()
        const commands = [[S.GetVerb, S.PodsKind, S.OutputFlag, S.WideOutput], [S.DescribeVerb, S.PodsKind], [S.LogsVerb, S.DeployPrefix + namespace, S.TailFlag]]
        for (const args of commands)
        {
            try
            {
                const out = await exec.Run(S.Kubectl, [S.ContextFlag, S.Context, S.NamespaceFlag, namespace, ...args])
                console.log(S.DiagHeader + args.join(S.Space) + '\n' + KubectlError.Redact(out.stdout))
            }
            catch (e)
            {
                console.log(S.DiagHeader + args.join(S.Space) + S.DetailSep + KubectlError.Redact(e instanceof Error ? e.message : String(e)))
            }
        }
    }

    private Expect(label: string, ok: boolean, detail: string = InClusterIdpSmoke.EmptyString): void
    {
        if (!ok)
        {
            this.failed = true
        }
        const suffix = detail === InClusterIdpSmoke.EmptyString ? InClusterIdpSmoke.EmptyString : InClusterIdpSmoke.DetailSep + detail
        console.log((ok ? InClusterIdpSmoke.PassTag : InClusterIdpSmoke.FailTag) + label + suffix)
    }

    public static IsEntryPoint(): boolean
    {
        return process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]
    }
}

if (InClusterIdpSmoke.IsEntryPoint())
{
    await InClusterIdpSmoke.Main()
}
