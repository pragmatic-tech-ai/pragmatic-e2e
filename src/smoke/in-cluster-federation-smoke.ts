/**
 * GATED real-cluster, real-browser PROBE smoke for in-cluster split-host IdP federation (SP-HIVE-6c). OPERATOR-RUN ONLY: NOT a
 * *.test.ts, NOT part of `tsx --test` / `npm test`, never executed by CI.
 *
 * Probe-only (migrate-and-retire ruling): it no longer creates a kind cluster, installs ingress-nginx, provisions the IdP
 * (InClusterIdpDriver), renders the tenant-admin bootstrap (TenantAdminBootstrap) or composes an in-process EnvironmentService
 * to create the two environments (that composition was the subject under test and belongs to pragmatic-platform-admin; see
 * retired-to-console-repo.md). It probes an ALREADY-PROVISIONED federated setup on the smoke cluster (see SmokeCluster), selected by:
 *
 *   E2E_FED_TENANT_ID      the tenant whose IdP + tenant-admin pod are deployed
 *   E2E_FED_BASE_DOMAIN    the browser base domain (default localtest.me)
 *   E2E_FED_ENV_A / _ENV_B two in-cluster environments federated to that IdP
 *   E2E_FED_OWNER_EMAIL + E2E_FED_OWNER_PASSWORD_FILE + E2E_FED_OWNER_PRINCIPAL   (browser half; password only ever read from a FILE)
 *
 *   npx tsx src/smoke/in-cluster-federation-smoke.ts
 *
 * kubectl probes: the IdP ingress is ssl-passthrough for idp-<tenant>.<baseDomain>; the IdP TLS Secret carries server.crt /
 * server.key / ca.crt and the admin-token Secret exists; the tenant-admin deployment is rolled out and its pod mounts a
 * ca.crt-ONLY Secret + the admin-token Secret and never the IdP TLS Secret; it answers /healthz over a port-forward; each
 * environment's Ingress serves <env>.<baseDomain> (TLS-terminating, never passthrough). Browser half (Playwright Chromium, host-resolver
 * MAP of the three hosts to 127.0.0.1, ignoreHTTPSErrors): full OIDC login at env A, /auth/session names the IdP account's principal,
 * then env B rides the IdP SSO cookie with NO second login form.
 *
 * Named skips (no e2e bring-up API): kind cluster + ingress-nginx passthrough install, in-cluster IdP provisioning and realm/owner
 * seeding, tenant-admin bootstrap deploy, environment Create through the console as hive-bound in-cluster envs, teardown.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium, type BrowserContext, type Page } from 'playwright'
import { KubectlError, NodeExecFile } from '@pragmatic-tech-ai/pragmatic-kube'
import { IdpLoginPage } from './idp-login-page.js'
import { SmokeCluster } from './smoke-cluster.js'

export class InClusterFederationSmoke
{
    private static readonly Context = SmokeCluster.Context()
    private static readonly TenantEnv = 'E2E_FED_TENANT_ID'
    private static readonly BaseDomainEnv = 'E2E_FED_BASE_DOMAIN'
    private static readonly EnvAEnv = 'E2E_FED_ENV_A'
    private static readonly EnvBEnv = 'E2E_FED_ENV_B'
    private static readonly OwnerEmailEnv = 'E2E_FED_OWNER_EMAIL'
    private static readonly OwnerPasswordFileEnv = 'E2E_FED_OWNER_PASSWORD_FILE'
    private static readonly OwnerPrincipalEnv = 'E2E_FED_OWNER_PRINCIPAL'
    private static readonly DefaultBaseDomain = 'localtest.me'
    private static readonly DefaultOwnerPrincipal = 'owner'

    /** Names mirrored from the in-cluster workload naming (the platform-admin renderer owns them). */
    private static readonly IdpNamePrefix = 'pragmatic-idp-'
    private static readonly IdpBrowserHostPrefix = 'idp-'
    private static readonly TlsSecretSuffix = '-tls'
    private static readonly AdminSecretSuffix = '-admin'
    private static readonly TenantAdminPrefix = 'pragmatic-tenant-admin-'
    private static readonly ConsoleIdpCaSuffix = '-idp-ca'
    private static readonly ConsoleIdpTokenSuffix = '-idp-token'
    private static readonly SystemNamespace = 'pragmatic-system'
    private static readonly EnvNamespacePrefix = 'pragmatic-env-'
    private static readonly HostDot = '.'
    private static readonly TenantPlanePort = 8443
    private static readonly PassthroughAnnotation = 'nginx\\.ingress\\.kubernetes\\.io/ssl-passthrough'
    private static readonly PassthroughTrue = 'true'

    private static readonly Kubectl = 'kubectl'
    private static readonly ContextFlag = '--context'
    private static readonly NamespaceFlag = '-n'
    private static readonly OutputFlag = '-o'
    private static readonly GetVerb = 'get'
    private static readonly RolloutVerb = 'rollout'
    private static readonly StatusVerb = 'status'
    private static readonly PortForwardVerb = 'port-forward'
    private static readonly SecretKind = 'secret'
    private static readonly IngressKind = 'ingress'
    private static readonly DeploymentKind = 'deployment'
    private static readonly DeploymentPrefix = 'deployment/'
    private static readonly ServicePrefix = 'service/'
    private static readonly NameOutput = 'name'
    private static readonly DataJsonPath = 'jsonpath={.data}'
    private static readonly IngressHostsJsonPath = 'jsonpath={.items[*].spec.rules[*].host}'
    private static readonly PassthroughJsonPath = 'jsonpath={.items[*].metadata.annotations.' + InClusterFederationSmoke.PassthroughAnnotation + '}'
    private static readonly PodSpecJsonPath = 'jsonpath={.spec.template.spec.volumes}'
    private static readonly RolloutTimeout = '--timeout=240s'
    private static readonly AutoLocalPort = ':'
    private static readonly ForwardingPattern = /127\.0\.0\.1:(\d+)/
    private static readonly DataEvent = 'data'
    private static readonly ErrorEvent = 'error'
    private static readonly ExitEvent = 'exit'
    private static readonly SigTerm = 'SIGTERM'
    private static readonly Utf8 = 'utf8'
    private static readonly ForwardTimeoutMs = 30000
    private static readonly ForwardTimeoutMessage = 'port-forward did not report a local port in time'
    private static readonly ForwardExitedMessage = 'port-forward exited before reporting a local port'
    private static readonly HealthPath = '/healthz'
    private static readonly LoopbackHttp = 'http://127.0.0.1:'
    private static readonly HealthOk = 200
    private static readonly RetryAttempts = 30
    private static readonly RetryIntervalMs = 2000
    private static readonly Unreachable = 'unreachable'

    private static readonly ExternalScheme = 'https'
    private static readonly SchemeSeparator = '://'
    private static readonly HostResolverFlag = '--host-resolver-rules='
    private static readonly MapPrefix = 'MAP '
    private static readonly MapSuffix = ' 127.0.0.1'
    private static readonly RuleSeparator = ', '
    private static readonly BeginPath = '/auth/oidc/begin?environment='
    private static readonly SessionPath = '/auth/session'
    private static readonly CallbackPathFragment = '/auth/oidc/callback'
    private static readonly SessionCookieName = 'ps_session'
    private static readonly CookieJoin = '='
    private static readonly TokenSep = '.'
    private static readonly TokenKey = 'token'
    private static readonly PrincipalIdKey = 'principalId'
    private static readonly TenantKey = 'tenant'
    private static readonly DetailStatus = 'status '
    private static readonly DetailPrincipal = ', principalId '
    private static readonly DetailTenant = ', tenant '
    private static readonly BodySelector = 'body'
    private static readonly CookieHeader = 'cookie'
    private static readonly FormWaitMs = 30000
    private static readonly CallbackWaitMs = 45000
    private static readonly SsoSettleMs = 1500

    private static readonly EmptyString = ''
    private static readonly Space = ' '
    private static readonly Comma = ','
    private static readonly PassTag = 'PASS '
    private static readonly FailTag = 'FAIL '
    private static readonly SkipTag = 'SKIP '
    private static readonly DetailSep = ' -- '
    private static readonly KeysTag = 'keys='
    private static readonly HostsTag = 'hosts='
    private static readonly CrashPrefix = 'smoke crashed: '
    private static readonly MissingConfigPrefix = 'federation smoke not configured; set '
    private static readonly OverallPass = 'OVERALL PASS'
    private static readonly OverallFail = 'OVERALL FAIL'
    private static readonly ExpectedTlsKeys = ['ca.crt', 'server.crt', 'server.key']
    private static readonly ExpectedCaKeys = ['ca.crt']
    private static readonly Labels = {
        IdpPassthrough: 'idp: Ingress serves idp-<tenant>.<baseDomain> with ssl-passthrough',
        IdpTls: 'idp: TLS Secret carries exactly server.crt/server.key/ca.crt',
        IdpAdmin: 'idp: admin-token Secret exists',
        TenantAdminRollout: 'tenant-admin: deployment rolled out',
        CaOnly: 'tenant-admin: console CA Secret is ca.crt-ONLY',
        TokenSecret: 'tenant-admin: admin-token Secret copy exists in pragmatic-system',
        NoTlsMount: 'tenant-admin: pod never mounts the IdP TLS Secret',
        Healthy: 'tenant-admin: /healthz answers over port-forward',
        EnvIngressA: 'env A: TLS-terminating Ingress serves <env>.<baseDomain>',
        EnvIngressB: 'env B: TLS-terminating Ingress serves <env>.<baseDomain>',
        LoginForm: 'env A: browser redirected to the IdP host and the login form rendered',
        SessionA: 'env A: full OIDC login; /auth/session names the IdP account principal in env A',
        Sso: 'env B: rode the IdP SSO cookie with NO login form',
        SessionB: 'env B: /auth/session names the same IdP account principal in env B',
    }
    private static readonly Skips = [
        'federation: kind cluster + ingress-nginx --enable-ssl-passthrough install -- needs an e2e backend cluster bring-up API (in-process setup retired to pragmatic-platform-admin)',
        'federation: in-cluster IdP provisioning (dual-SAN cert) + realm/owner seeding -- needs an e2e backend IdP bring-up API and an IdP admin-credential inspection endpoint',
        'federation: tenant-admin deploy via TenantAdminBootstrap with spec.idp -- needs an e2e backend tenant-console install API',
        'federation: create two hive-bound in-cluster environments federated to the IdP -- needs an e2e hive-bound environment bring-up API (API Create covered by environment-service.test.ts)',
        'federation: teardown of envs/cluster -- the probe does not own the lifecycle (no bring-up API)',
    ]

    private failed = false
    private forward: ChildProcess | undefined
    private readonly exec = new NodeExecFile()

    public static IsEntryPoint(): boolean
    {
        return process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]
    }

    public static async Main(): Promise<void>
    {
        const ok = await new InClusterFederationSmoke().Run()
        console.log(ok ? InClusterFederationSmoke.OverallPass : InClusterFederationSmoke.OverallFail)
        process.exit(ok ? 0 : 1)
    }

    public async Run(): Promise<boolean>
    {
        const S = InClusterFederationSmoke
        const tenantId = process.env[S.TenantEnv]
        const envA = process.env[S.EnvAEnv]
        const envB = process.env[S.EnvBEnv]
        if (tenantId === undefined || envA === undefined || envB === undefined)
        {
            console.log(S.MissingConfigPrefix + [S.TenantEnv, S.EnvAEnv, S.EnvBEnv].join(S.Comma + S.Space))
            return false
        }
        const baseDomain = process.env[S.BaseDomainEnv] ?? S.DefaultBaseDomain
        try
        {
            await this.ProbeIdp(tenantId, baseDomain)
            await this.ProbeTenantAdmin(tenantId)
            await this.ProbeEnvIngress(envA, baseDomain, S.Labels.EnvIngressA)
            await this.ProbeEnvIngress(envB, baseDomain, S.Labels.EnvIngressB)
            await this.DriveBrowser(tenantId, baseDomain, envA, envB)
            for (const skip of S.Skips)
            {
                console.log(S.SkipTag + skip)
            }
        }
        catch (err)
        {
            this.failed = true
            console.log(S.CrashPrefix + KubectlError.Redact(err instanceof Error ? err.message : String(err)))
        }
        finally
        {
            this.StopForward()
        }
        return !this.failed
    }

    /** The IdP namespace's Ingress is ssl-passthrough for the browser host; the TLS and admin Secrets are present (key names only). */
    private async ProbeIdp(tenantId: string, baseDomain: string): Promise<void>
    {
        const S = InClusterFederationSmoke
        const ns = S.IdpNamePrefix + tenantId
        const hosts = (await this.Kubectl(S.GetVerb, S.IngressKind, S.NamespaceFlag, ns, S.OutputFlag, S.IngressHostsJsonPath)).trim().split(S.Space)
        const passthrough = (await this.Kubectl(S.GetVerb, S.IngressKind, S.NamespaceFlag, ns, S.OutputFlag, S.PassthroughJsonPath)).trim()
        this.Expect(S.Labels.IdpPassthrough, hosts.includes(S.IdpHostOf(tenantId, baseDomain)) && passthrough.split(S.Space).every(v => v === S.PassthroughTrue), S.HostsTag + hosts.join(S.Comma))
        const tlsKeys = await this.SecretKeys(ns, ns + S.TlsSecretSuffix)
        this.Expect(S.Labels.IdpTls, tlsKeys.join(S.Comma) === S.ExpectedTlsKeys.join(S.Comma), S.KeysTag + tlsKeys.join(S.Comma))
        this.Expect(S.Labels.IdpAdmin, (await this.SecretKeys(ns, ns + S.AdminSecretSuffix)).length > 0)
    }

    /** The tenant-admin deployment is rolled out with ca.crt-only + admin-token Secrets, never the IdP TLS Secret, and is healthy over a port-forward. */
    private async ProbeTenantAdmin(tenantId: string): Promise<void>
    {
        const S = InClusterFederationSmoke
        const name = S.TenantAdminPrefix + tenantId
        const ns = S.SystemNamespace
        const rollout = await this.Attempt(() => this.Kubectl(S.RolloutVerb, S.StatusVerb, S.DeploymentPrefix + name, S.NamespaceFlag, ns, S.RolloutTimeout))
        this.Expect(S.Labels.TenantAdminRollout, rollout.ok, rollout.ok ? S.EmptyString : rollout.detail)
        const caKeys = await this.SecretKeys(ns, name + S.ConsoleIdpCaSuffix)
        this.Expect(S.Labels.CaOnly, caKeys.join(S.Comma) === S.ExpectedCaKeys.join(S.Comma), S.KeysTag + caKeys.join(S.Comma))
        this.Expect(S.Labels.TokenSecret, (await this.SecretKeys(ns, name + S.ConsoleIdpTokenSuffix)).length > 0)
        const volumes = await this.Kubectl(S.GetVerb, S.DeploymentKind, name, S.NamespaceFlag, ns, S.OutputFlag, S.PodSpecJsonPath)
        this.Expect(S.Labels.NoTlsMount, !volumes.includes(S.IdpNamePrefix + tenantId + S.TlsSecretSuffix))
        this.forward = this.StartForward(ns, name, S.TenantPlanePort)
        const port = await S.LocalPortOf(this.forward)
        const status = await this.Retry(async () => this.HealthStatus(port))
        this.Expect(S.Labels.Healthy, status === S.HealthOk, S.DetailStatus + String(status))
    }

    /** The environment's Ingress serves <env>.<baseDomain> and is NOT ssl-passthrough (the controller terminates TLS for the HTTP env server). */
    private async ProbeEnvIngress(envName: string, baseDomain: string, label: string): Promise<void>
    {
        const S = InClusterFederationSmoke
        const ns = S.EnvNamespacePrefix + envName
        const hosts = (await this.Kubectl(S.GetVerb, S.IngressKind, S.NamespaceFlag, ns, S.OutputFlag, S.IngressHostsJsonPath)).trim().split(S.Space)
        const passthrough = (await this.Kubectl(S.GetVerb, S.IngressKind, S.NamespaceFlag, ns, S.OutputFlag, S.PassthroughJsonPath)).trim()
        this.Expect(label, hosts.includes(S.EnvHostOf(envName, baseDomain)) && !passthrough.split(S.Space).includes(S.PassthroughTrue), S.HostsTag + hosts.join(S.Comma))
    }

    /** Real Chromium through the Ingress hosts: full login at env A, then env B on the IdP SSO cookie. Skipped (printed) when the owner credentials are not configured. */
    private async DriveBrowser(tenantId: string, baseDomain: string, envA: string, envB: string): Promise<void>
    {
        const S = InClusterFederationSmoke
        const email = process.env[S.OwnerEmailEnv]
        const passwordFile = process.env[S.OwnerPasswordFileEnv]
        if (email === undefined || passwordFile === undefined)
        {
            console.log(S.SkipTag + S.Labels.SessionA + S.DetailSep + S.MissingConfigPrefix + S.OwnerEmailEnv + S.Comma + S.Space + S.OwnerPasswordFileEnv)
            return
        }
        const password = readFileSync(passwordFile, S.Utf8).trim()
        const principal = process.env[S.OwnerPrincipalEnv] ?? S.DefaultOwnerPrincipal
        const idpHost = S.IdpHostOf(tenantId, baseDomain)
        const rules = [idpHost, S.EnvHostOf(envA, baseDomain), S.EnvHostOf(envB, baseDomain)].map(h => S.MapPrefix + h + S.MapSuffix).join(S.RuleSeparator)
        const browser = await chromium.launch({ args: [S.HostResolverFlag + rules] })
        try
        {
            const context = await browser.newContext({ ignoreHTTPSErrors: true })
            const pageA = await context.newPage()
            await pageA.goto(S.OriginOf(envA, baseDomain) + S.BeginPath + encodeURIComponent(envA))
            await IdpLoginPage.WaitForForm(pageA, S.FormWaitMs)
            this.Expect(S.Labels.LoginForm, new URL(pageA.url()).host.startsWith(idpHost))
            await IdpLoginPage.Submit(pageA, email, password)
            await pageA.waitForURL(url => url.pathname.includes(S.CallbackPathFragment), { timeout: S.CallbackWaitMs })
            await this.AssertSession(context, pageA, S.OriginOf(envA, baseDomain), envA, principal, S.Labels.SessionA)

            const pageB = await context.newPage()
            await pageB.goto(S.OriginOf(envB, baseDomain) + S.BeginPath + encodeURIComponent(envB))
            await pageB.waitForURL(url => url.pathname.includes(S.CallbackPathFragment), { timeout: S.CallbackWaitMs })
            await pageB.waitForTimeout(S.SsoSettleMs)
            this.Expect(S.Labels.Sso, (await pageB.$(IdpLoginPage.EmailSelector)) === null)
            await this.AssertSession(context, pageB, S.OriginOf(envB, baseDomain), envB, principal, S.Labels.SessionB)
        }
        finally
        {
            await browser.close()
        }
    }

    /** The callback page body is JSON carrying the session token; /auth/session with that cookie must name the IdP account's principal in this environment. */
    private async AssertSession(context: BrowserContext, page: Page, origin: string, envName: string, principal: string, label: string): Promise<void>
    {
        const S = InClusterFederationSmoke
        const body = JSON.parse(await page.innerText(S.BodySelector)) as Record<string, unknown>
        const cookie = S.SessionCookieName + S.CookieJoin + envName + S.TokenSep + String(body[S.TokenKey])
        const session = await context.request.get(origin + S.SessionPath, { headers: { [S.CookieHeader]: cookie } })
        const info = (await session.json()) as Record<string, unknown>
        const ok = session.ok() && info[S.PrincipalIdKey] === principal && info[S.TenantKey] === envName
        this.Expect(label, ok, S.DetailStatus + String(session.status()) + S.DetailPrincipal + String(info[S.PrincipalIdKey]) + S.DetailTenant + String(info[S.TenantKey]))
    }

    private static IdpHostOf(tenantId: string, baseDomain: string): string
    {
        const S = InClusterFederationSmoke
        return S.IdpBrowserHostPrefix + tenantId + S.HostDot + baseDomain
    }

    private static EnvHostOf(envName: string, baseDomain: string): string
    {
        return envName + InClusterFederationSmoke.HostDot + baseDomain
    }

    private static OriginOf(envName: string, baseDomain: string): string
    {
        const S = InClusterFederationSmoke
        return S.ExternalScheme + S.SchemeSeparator + S.EnvHostOf(envName, baseDomain)
    }

    /** A Secret's data key NAMES, sorted (values are never read into output). */
    private async SecretKeys(namespace: string, secret: string): Promise<string[]>
    {
        const S = InClusterFederationSmoke
        const out = await this.Kubectl(S.GetVerb, S.SecretKind, secret, S.NamespaceFlag, namespace, S.OutputFlag, S.DataJsonPath)
        return out.trim() === S.EmptyString ? [] : Object.keys(JSON.parse(out) as Record<string, unknown>).sort()
    }

    private async HealthStatus(port: number): Promise<number>
    {
        const S = InClusterFederationSmoke
        // The tenant plane serves plain HTTP behind the pod's Service; TLS is the Ingress's concern.
        const response = await fetch(S.LoopbackHttp + String(port) + S.HealthPath).catch(() => undefined)
        if (response === undefined)
        {
            throw new Error(S.Unreachable)
        }
        return response.status
    }

    private StartForward(namespace: string, deployment: string, targetPort: number): ChildProcess
    {
        const S = InClusterFederationSmoke
        return spawn(S.Kubectl, [S.ContextFlag, S.Context, S.NamespaceFlag, namespace, S.PortForwardVerb, S.ServicePrefix + deployment, S.AutoLocalPort + String(targetPort)], { stdio: ['ignore', 'pipe', 'pipe'] })
    }

    private static LocalPortOf(child: ChildProcess): Promise<number>
    {
        const S = InClusterFederationSmoke
        return new Promise<number>((resolve, reject) =>
        {
            const timer = setTimeout(() => reject(new Error(S.ForwardTimeoutMessage)), S.ForwardTimeoutMs)
            child.stdout?.on(S.DataEvent, (chunk: Buffer) =>
            {
                const match = S.ForwardingPattern.exec(chunk.toString(S.Utf8))
                if (match !== null)
                {
                    clearTimeout(timer)
                    resolve(Number(match[1]))
                }
            })
            child.on(S.ErrorEvent, err =>
            {
                clearTimeout(timer)
                reject(err)
            })
            child.on(S.ExitEvent, () =>
            {
                clearTimeout(timer)
                reject(new Error(S.ForwardExitedMessage))
            })
        })
    }

    private StopForward(): void
    {
        this.forward?.kill(InClusterFederationSmoke.SigTerm)
        this.forward = undefined
    }

    private async Kubectl(...args: string[]): Promise<string>
    {
        const S = InClusterFederationSmoke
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
            return { ok: false, detail: KubectlError.Redact(err instanceof Error ? err.message : String(err)) }
        }
    }

    private async Retry<T>(action: () => Promise<T>): Promise<T>
    {
        const S = InClusterFederationSmoke
        let last: unknown
        for (let attempt = 0; attempt < S.RetryAttempts; attempt++)
        {
            try
            {
                return await action()
            }
            catch (err)
            {
                last = err
                await new Promise<void>(resolve => setTimeout(resolve, S.RetryIntervalMs))
            }
        }
        throw last
    }

    private Expect(label: string, ok: boolean, detail: string = InClusterFederationSmoke.EmptyString): void
    {
        const S = InClusterFederationSmoke
        if (!ok)
        {
            this.failed = true
        }
        console.log((ok ? S.PassTag : S.FailTag) + label + (detail !== S.EmptyString && !ok ? S.DetailSep + detail : S.EmptyString))
    }
}

if (InClusterFederationSmoke.IsEntryPoint())
{
    await InClusterFederationSmoke.Main()
}
