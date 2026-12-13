/**
 * GATED real-cluster PROBE smoke for an in-hive tenant console. NOT a *.test.ts, NOT part of `tsx --test`:
 *
 *   npx tsx src/smoke/in-hive-console-smoke.ts
 *
 * Probe-only (migrate-and-retire ruling): it no longer drives the console install in-process (the former operator-API
 * settings/install/owner-password flow, the K8sManifestBuilder-derived bring-up, the Chromium IdP sign-in and the discovery /
 * email-domain steps were the console subject under test and belong to pragmatic-platform-admin / pragmatic-tenant-admin; see
 * retired-to-console-repo.md). It probes an ALREADY-RUNNING in-hive console on the smoke cluster (see SmokeCluster) with e2e-owned
 * kubectl calls. Selectors (all optional, env):
 *
 *   E2E_CONSOLE_HIVE_ID          hive whose agent token Secret is probed        (default default-pragmatic-hive)
 *   E2E_CONSOLE_ENV_NAME         an environment the console created: its namespace labels (hive + pod-security baseline),
 *                                the console RoleBinding and the server rollout are probed (skipped when unset)
 *   E2E_CONSOLE_REMOVED_ENV      an environment the console deleted: its namespace must be gone
 *   E2E_CONSOLE_REMOVED_TENANT   a tenant whose console was removed: its IdP namespace is gone and no console ClusterRole,
 *                                admission policy or binding remains
 *
 * Probes: pragmatic-system and the hive agent token Secret exist; the `nginx` IngressClass is present; the env namespace
 * carries the hive label and pod-security enforce=baseline, has the pragmatic-tenant-console RoleBinding and a rolled-out server
 * Deployment; a removed env namespace is gone; a removed console leaves no ClusterRoles or admission policy/bindings.
 *
 * Named skips (no e2e backend console bring-up / operator-API driver here): console settings + install to deployed, TLS handshake
 * against the development CA, owner password, browser IdP sign-in, environment create/delete from the console, advert + discovery
 * + email-domain steps, console DELETE.
 */
import { SmokeCluster } from './smoke-cluster.js'
import { fileURLToPath } from 'node:url'
import { KubectlError, NodeExecFile } from '@pragmatic-tech-ai/pragmatic-kube'

export class InHiveConsoleSmoke
{
    private static readonly Context = SmokeCluster.Context()
    private static readonly HiveEnv = 'E2E_CONSOLE_HIVE_ID'
    private static readonly EnvNameEnv = 'E2E_CONSOLE_ENV_NAME'
    private static readonly RemovedEnvEnv = 'E2E_CONSOLE_REMOVED_ENV'
    private static readonly RemovedTenantEnv = 'E2E_CONSOLE_REMOVED_TENANT'
    private static readonly DefaultHive = 'default-pragmatic-hive'

    /** Mirrors the console workload naming (tenant-plane manifest builder): kept here so no engine import is needed. */
    private static readonly SystemNamespace = 'pragmatic-system'
    private static readonly AgentPrefix = 'pragmatic-hive-'
    private static readonly AgentTokenSuffix = '-agent-token'
    private static readonly EnvNamespacePrefix = 'pragmatic-env-'
    private static readonly ServerSuffix = '-server'
    private static readonly TenantConsoleBindingName = 'pragmatic-tenant-console'
    private static readonly IdpPrefix = 'pragmatic-idp-'
    private static readonly TenantAdminPrefix = 'pragmatic-tenant-admin-'

    private static readonly Kubectl = 'kubectl'
    private static readonly ContextFlag = '--context'
    private static readonly NamespaceFlag = '-n'
    private static readonly GetVerb = 'get'
    private static readonly RolloutVerb = 'rollout'
    private static readonly StatusVerb = 'status'
    private static readonly OutputFlag = '-o'
    private static readonly Json = 'json'
    private static readonly NameOutput = 'name'
    private static readonly IgnoreNotFound = '--ignore-not-found'
    private static readonly NamespaceKind = 'namespace'
    private static readonly SecretKind = 'secret'
    private static readonly RoleBindingKind = 'rolebinding'
    private static readonly IngressClassKind = 'ingressclass'
    private static readonly ClusterRoleKind = 'clusterroles'
    private static readonly AdmissionPolicyKind = 'validatingadmissionpolicies'
    private static readonly AdmissionBindingKind = 'validatingadmissionpolicybindings'
    private static readonly DeploymentPrefix = 'deployment/'
    private static readonly EnvRolloutTimeout = '--timeout=300s'
    private static readonly NginxClass = 'nginx'
    private static readonly HiveLabel = 'pragmatic/hive'
    private static readonly PodSecurityEnforceLabel = 'pod-security.kubernetes.io/enforce'
    private static readonly PodSecurityBaseline = 'baseline'
    private static readonly ClusterRolePrefix = 'clusterrole.rbac.authorization.k8s.io/'
    private static readonly KindSeparator = ','
    private static readonly PathSeparator = '/'
    private static readonly LineBreak = /\r?\n/
    private static readonly KubectlTimeoutMs = 600000
    private static readonly PollIntervalMs = 2000
    private static readonly NamespaceGoneDeadlineMs = 2 * 60 * 1000

    private static readonly PassTag = 'PASS '
    private static readonly FailTag = 'FAIL '
    private static readonly SkipTag = 'SKIP '
    private static readonly DetailSep = ' -- '
    private static readonly CrashPrefix = 'smoke crashed: '
    private static readonly OverallPass = 'OVERALL PASS'
    private static readonly OverallFail = 'OVERALL FAIL'
    private static readonly RemainingWord = 'remaining: '
    private static readonly NoneWord = 'none'
    private static readonly ListSep = ', '
    private static readonly EmptyString = ''
    private static readonly Labels = {
        Preflight: 'preflight: pragmatic-system and the hive agent token Secret exist',
        IngressPresent: 'preflight: IngressClass nginx present',
        EnvLabels: 'env namespace carries the hive label and pod-security enforce=baseline',
        EnvBinding: 'env namespace has RoleBinding pragmatic-tenant-console',
        EnvReady: 'env server Deployment rolled out',
        EnvGone: 'removed env namespace is gone within 2 minutes',
        IdpGone: 'removed console: IdP namespace is gone',
        NoClusterRoles: 'removed console: no pragmatic-tenant-admin-<tenant> ClusterRole remains',
        NoAdmission: 'removed console: no console admission policy or binding remains',
    }
    private static readonly Skips = [
        'console: PUT settings (development TLS) + POST console-install reaches deployed -- needs an e2e backend console bring-up API (operator-API driver retired to pragmatic-platform-admin)',
        'console: TLS handshake verifies against the development CA -- needs the console install status (devCaFile) from a bring-up API',
        'console: POST console/owner-password returns owner credentials -- needs an e2e backend console bring-up API',
        'console: browser IdP sign-in lands on the console with a session and profile -- needs the owner credentials from a bring-up API',
        'console: environment create/delete from the console (POST/DELETE /tenant-api/environments) -- needs a signed-in console session from a bring-up API',
        'console: advert reported + desktop discovery + email-domain approve/revoke -- needs the operator-API driver (retired to pragmatic-platform-admin)',
        'console: DELETE console and advert forgotten -- the probe does not own the console lifecycle (no bring-up API)',
    ]

    private failed = false
    private readonly exec = new NodeExecFile(InHiveConsoleSmoke.KubectlTimeoutMs)

    public static IsEntryPoint(): boolean
    {
        return process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]
    }

    public static async Main(): Promise<void>
    {
        const ok = await new InHiveConsoleSmoke().Run()
        console.log(ok ? InHiveConsoleSmoke.OverallPass : InHiveConsoleSmoke.OverallFail)
        process.exit(ok ? 0 : 1)
    }

    public async Run(): Promise<boolean>
    {
        const S = InHiveConsoleSmoke
        try
        {
            await this.Preflight(process.env[S.HiveEnv] ?? S.DefaultHive)
            const envName = process.env[S.EnvNameEnv]
            if (envName !== undefined && envName !== S.EmptyString)
            {
                await this.CheckEnvironment(envName, process.env[S.HiveEnv] ?? S.DefaultHive)
            }
            const removedEnv = process.env[S.RemovedEnvEnv]
            if (removedEnv !== undefined && removedEnv !== S.EmptyString)
            {
                this.Expect(S.Labels.EnvGone, await this.WaitNamespaceGone(S.EnvNamespacePrefix + removedEnv))
            }
            const removedTenant = process.env[S.RemovedTenantEnv]
            if (removedTenant !== undefined && removedTenant !== S.EmptyString)
            {
                await this.CheckConsoleRemoved(removedTenant)
            }
        }
        catch (err)
        {
            this.failed = true
            console.log(S.CrashPrefix + this.Scrub(err))
        }
        for (const skip of S.Skips)
        {
            console.log(S.SkipTag + skip)
        }
        return !this.failed
    }

    /** The hive's system namespace and agent token exist, and the nginx IngressClass is present. */
    private async Preflight(hiveId: string): Promise<void>
    {
        const S = InHiveConsoleSmoke
        await this.Kubectl([S.GetVerb, S.NamespaceKind, S.SystemNamespace, S.OutputFlag, S.NameOutput])
        await this.Kubectl([S.GetVerb, S.SecretKind, S.AgentPrefix + hiveId + S.AgentTokenSuffix, S.NamespaceFlag, S.SystemNamespace, S.OutputFlag, S.NameOutput])
        this.Expect(S.Labels.Preflight, true)
        const nginx = await this.Kubectl([S.GetVerb, S.IngressClassKind, S.NginxClass, S.IgnoreNotFound, S.OutputFlag, S.NameOutput])
        this.Expect(S.Labels.IngressPresent, nginx.trim().length > 0)
    }

    /** An environment the console created: labels (hive + PSA baseline), the console's RoleBinding, and the server rollout. */
    private async CheckEnvironment(envName: string, hiveId: string): Promise<void>
    {
        const S = InHiveConsoleSmoke
        const ns = S.EnvNamespacePrefix + envName
        const doc = JSON.parse(await this.Kubectl([S.GetVerb, S.NamespaceKind, ns, S.OutputFlag, S.Json])) as { metadata?: { labels?: Record<string, string> } }
        const labels = doc.metadata?.labels ?? {}
        this.Expect(S.Labels.EnvLabels, labels[S.HiveLabel] === hiveId && labels[S.PodSecurityEnforceLabel] === S.PodSecurityBaseline, JSON.stringify(labels))
        const binding = await this.Kubectl([S.GetVerb, S.RoleBindingKind, S.TenantConsoleBindingName, S.NamespaceFlag, ns, S.IgnoreNotFound, S.OutputFlag, S.NameOutput])
        this.Expect(S.Labels.EnvBinding, binding.trim().length > 0)
        const ready = await this.Attempt(() => this.Kubectl([S.RolloutVerb, S.StatusVerb, S.DeploymentPrefix + ns + S.ServerSuffix, S.NamespaceFlag, ns, S.EnvRolloutTimeout]))
        this.Expect(S.Labels.EnvReady, ready.ok, ready.detail)
    }

    /** A tenant whose console was removed: IdP namespace gone, no console ClusterRole, admission policy or binding left. */
    private async CheckConsoleRemoved(tenant: string): Promise<void>
    {
        const S = InHiveConsoleSmoke
        this.Expect(S.Labels.IdpGone, await this.WaitNamespaceGone(S.IdpPrefix + tenant))
        const name = S.TenantAdminPrefix + tenant
        const roles = await this.Attempt(() => this.Kubectl([S.GetVerb, S.ClusterRoleKind, S.OutputFlag, S.NameOutput]))
        const prefix = S.ClusterRolePrefix + name
        const left = roles.detail.split(S.LineBreak).filter(l => l.startsWith(prefix))
        this.Expect(S.Labels.NoClusterRoles, roles.ok && left.length === 0, S.RemainingWord + (left.length === 0 ? S.NoneWord : left.join(S.ListSep)))
        const policies = await this.Attempt(() => this.Kubectl([S.GetVerb, S.AdmissionPolicyKind + S.KindSeparator + S.AdmissionBindingKind, S.OutputFlag, S.NameOutput]))
        const fences = policies.detail.split(S.LineBreak).filter(l => l.endsWith(S.PathSeparator + name))
        this.Expect(S.Labels.NoAdmission, policies.ok && fences.length === 0, S.RemainingWord + (fences.length === 0 ? S.NoneWord : fences.join(S.ListSep)))
    }

    private async WaitNamespaceGone(namespace: string): Promise<boolean>
    {
        const S = InHiveConsoleSmoke
        const deadline = Date.now() + S.NamespaceGoneDeadlineMs
        while (Date.now() < deadline)
        {
            const found = await this.Kubectl([S.GetVerb, S.NamespaceKind, namespace, S.IgnoreNotFound, S.OutputFlag, S.NameOutput])
            if (found.trim().length === 0)
            {
                return true
            }
            await InHiveConsoleSmoke.Sleep(S.PollIntervalMs)
        }
        return false
    }

    private async Kubectl(args: string[]): Promise<string>
    {
        const S = InHiveConsoleSmoke
        try
        {
            const { stdout } = await this.exec.Run(S.Kubectl, [S.ContextFlag, S.Context, ...args])
            return stdout
        }
        catch (e: unknown)
        {
            const err = e as { stderr?: unknown; message?: unknown }
            throw new KubectlError(typeof err.stderr === 'string' && err.stderr.length > 0 ? err.stderr : String(err.message ?? e))
        }
    }

    /** Runs an action; ok + its output, or not ok + the scrubbed error text. */
    private async Attempt(action: () => Promise<string>): Promise<{ ok: boolean; detail: string }>
    {
        try
        {
            return { ok: true, detail: await action() }
        }
        catch (err)
        {
            return { ok: false, detail: this.Scrub(err) }
        }
    }

    private Scrub(err: unknown): string
    {
        return KubectlError.Redact(err instanceof Error ? err.message : String(err))
    }

    private Expect(label: string, ok: boolean, detail: string = InHiveConsoleSmoke.EmptyString): void
    {
        const S = InHiveConsoleSmoke
        if (!ok)
        {
            this.failed = true
        }
        console.log((ok ? S.PassTag : S.FailTag) + label + (detail !== S.EmptyString && !ok ? S.DetailSep + detail : S.EmptyString))
    }

    private static Sleep(ms: number): Promise<void>
    {
        return new Promise<void>(resolve => setTimeout(resolve, ms))
    }
}

if (InHiveConsoleSmoke.IsEntryPoint())
{
    await InHiveConsoleSmoke.Main()
}
