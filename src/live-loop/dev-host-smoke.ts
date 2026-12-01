/**
 * OPERATOR-RUN smoke of the hermetic dev host, up to the point just BEFORE a hive is placed (NOT a *.test.ts, never run by CI).
 * It starts what the live-loop stack starts (the console's Postgres, the local central login, the console with the Hosted
 * infra target, the edge and its https front, the host agent) through `DevHost.Start`, which waits for the host's first
 * capacity report, then checks, as the customer admin of the e2e client:
 *
 *   - the clients ledger's statement for the e2e client is accepted (the console's internal listener, :7002, answers);
 *   - the customer API answers a call that carries a central-login token minted by the LOCAL issuer, over the CA the console
 *     was configured with (`list-tenants`), and refuses the same call without a token;
 *   - no kind cluster appeared (the cluster list is the same before and after).
 *
 * It never calls PlaceHive and creates no cluster. Then it stops everything it started (`Stop`, and the console's Postgres).
 * Its output goes to the console and to `dev-host-smoke.log` in the stack folder (no secret is printed).
 *
 *   npx tsx src/live-loop/dev-host-smoke.ts
 *
 * Run it where the host agent runs (WSL, Linux): PRAGMATIC_E2E_STACK_DIR names the stack folder and
 * PRAGMATIC_E2E_HOST_STATE_DIR the host agent's state directory (a folder of the Linux filesystem).
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DevHost, DevHostNames, type DevHostHandle } from '../dev/dev-host.js'
import { DevHostAdapters, KindCliRunner, LocalConsolePlacementClient } from '../dev/dev-host-adapters.js'
import { RepositoryRoots } from '../stack/repository-roots.js'
import { Waiter } from '../journey/waiter.js'
import { LiveLoopEntitlements } from './live-loop-entitlements.js'
import { LiveLoopStack, LiveLoopStackNames, LiveLoopStackSeed } from './live-loop-stack.js'
import { CustomerApiLink } from '@pragmatic-tech-ai/pragmatic-customer-api-contract'

export class DevHostSmoke
{
    private static readonly LogFileName = 'dev-host-smoke.log'
    private static readonly Utf8 = 'utf8'
    private static readonly NewLine = '\n'
    private static readonly Steps = {
        Prepare: '[smoke] console Postgres, operator password and ledger link secret prepared',
        Started: '[smoke] dev host up: console, edge, channel front, host agent; the host has made its first capacity report',
        Host: '[smoke] host row: ',
        Seed: '[smoke] ledger statement for the e2e client accepted',
        Tenants: '[smoke] customer API list-tenants with the local central-login token answered; tenants: ',
        NoToken: '[smoke] customer API refuses a call without the token: status ',
        NoCluster: '[smoke] no kind cluster was created (the list is unchanged): ',
        Stopped: '[smoke] stopped; the console Postgres is removed',
        Green: '[smoke] GREEN',
    }
    private static readonly ClustersChangedPrefix = 'the kind cluster list changed during the smoke: '
    private static readonly UnexpectedTokenlessStatusPrefix = 'a call without a customer token was answered with status '
    private static readonly StatusOk = 200
    private static readonly MethodPost = 'POST'
    private static readonly ContentTypeHeader = 'content-type'
    private static readonly JsonType = 'application/json'
    private static readonly EntitlementsSecretEnv = 'PRAGMATIC_ADMIN_ENTITLEMENTS_SECRET_FILE'
    private static readonly Comma = ', '
    private static readonly None = '(none)'
    private static readonly ListTenantsBody = JSON.stringify({ ClientId: LiveLoopStackNames.ClientId })

    public static async Main(): Promise<void>
    {
        const S = DevHostSmoke
        mkdirSync(LiveLoopStackNames.StackDir, { recursive: true })
        const stack = new LiveLoopStack()
        const kind = new KindCliRunner()
        let handle: DevHostHandle | undefined
        let failure: unknown
        try
        {
            const clustersBefore = [...await kind.ListClusters()].sort()
            const options = await stack.PrepareHost()
            S.Log(S.Steps.Prepare)
            const seams = DevHostAdapters.Seams(options)
            handle = await new DevHost(seams, options, new Waiter(), RepositoryRoots.FromEnvironment(process.env)).Start()
            S.Log(S.Steps.Started)
            const hosts = await seams.Hosts.ListHosts()
            S.Log(S.Steps.Host + hosts.map(host => host.Machine + ' lastReportAt=' + String(host.LastReportAt) + ' freeSlots=' + String(host.FreeSlots)).join(S.Comma))
            await new LiveLoopStackSeed(LiveLoopEntitlements.FromSecretFile(DevHostNames.InternalApiBase, options.ConsoleEnv[S.EntitlementsSecretEnv] as string)).Seed()
            S.Log(S.Steps.Seed)
            const tenants = await (seams.Placement as LocalConsolePlacementClient).ListTenantIds()
            S.Log(S.Steps.Tenants + (tenants.length === 0 ? S.None : tenants.join(S.Comma)))
            const tokenless = await fetch(DevHostNames.InternalApiBase + CustomerApiLink.InternalPathOf('list-tenants' as never), { method: S.MethodPost, headers: { [S.ContentTypeHeader]: S.JsonType }, body: S.ListTenantsBody })
            await tokenless.text()
            S.Log(S.Steps.NoToken + String(tokenless.status))
            if (tokenless.status === S.StatusOk)
            {
                throw new Error(S.UnexpectedTokenlessStatusPrefix + String(tokenless.status))
            }
            const clustersAfter = [...await kind.ListClusters()].sort()
            if (clustersAfter.join(S.Comma) !== clustersBefore.join(S.Comma))
            {
                throw new Error(S.ClustersChangedPrefix + clustersBefore.join(S.Comma) + ' -> ' + clustersAfter.join(S.Comma))
            }
            S.Log(S.Steps.NoCluster + String(clustersAfter.length) + ' clusters')
        }
        catch (error)
        {
            failure = error
        }
        finally
        {
            await handle?.Stop().catch(error => S.Log((error as Error).message))
            await stack.RemoveSupport()
            S.Log(S.Steps.Stopped)
        }
        if (failure !== undefined)
        {
            throw new Error(stack.Redact(failure instanceof Error ? failure.message : String(failure)))
        }
        S.Log(S.Steps.Green)
    }

    private static Log(line: string): void
    {
        console.log(line)
        appendFileSync(join(LiveLoopStackNames.StackDir, DevHostSmoke.LogFileName), line + DevHostSmoke.NewLine, DevHostSmoke.Utf8)
    }
}

DevHostSmoke.Main().catch(error =>
{
    console.error((error as Error).message)
    process.exitCode = 1
})
