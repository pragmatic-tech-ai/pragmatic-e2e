import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { dirname, join } from 'node:path'
import { EnvironmentWorkloadFactory, K8sManifestBuilder, NetPortProbe, PortAllocator } from '@pragmatic-tech-ai/pragmatic-tenant-plane'
import { type IExecFile, NodeExecFile } from '@pragmatic-tech-ai/pragmatic-kube'
import type { LiveLoopStackDescriptor } from './live-loop-stack.js'
import type { ILoopComposition, ILoopDatabase, ILoopReach } from './loop-orchestrator.js'
import { LoopApiAnswers, type ILoopApi } from '../runtime/server/loop-api.js'
import { LazyOwnerApi } from '../runtime/server/lazy-owner-api.js'
import { StackLoopGraphs, TenantApiLoopEnvironments, type ILoopEnvironments, type ILoopGraphs } from '../runtime/server/loop-environments.js'
import { ProcessTree } from './process-tree.js'

export { LoopApiAnswers, LazyOwnerApi, StackLoopGraphs, TenantApiLoopEnvironments }
export type { ILoopApi }

/**
 * SQL through `psql` in the environment's Postgres pod (`kubectl exec`), as the database's own user; the statement is passed as
 * an argument, never logged. Returns the row count psql reports for the last statement (0 when it reports none).
 */
export class KubectlLoopDatabase implements ILoopDatabase
{
    private static readonly Kubectl = 'kubectl'
    private static readonly ContextFlag = '--context'
    private static readonly NamespaceFlag = '-n'
    private static readonly ExecVerb = 'exec'
    private static readonly PodOrdinalSuffix = '-0'
    private static readonly ArgsSeparator = '--'
    private static readonly Shell = 'sh'
    private static readonly ShellCommandFlag = '-c'
    private static readonly PsqlScript = 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"'
    private static readonly ScriptName = 'loop-db-exec'
    private static readonly ExecFailedMessage = 'psql in the environment database failed: '
    private static readonly ErrorLinePrefix = 'ERROR:'
    private static readonly ErrorJoin = ' | '
    private static readonly LinePattern = /\r?\n/
    private static readonly CountPattern = /(?:INSERT \d+|UPDATE|DELETE|SELECT|CREATE TABLE AS|MERGE|COPY) (\d+)\s*$/

    public constructor(private readonly kubeContext: string, private readonly exec: IExecFile = new NodeExecFile())
    {
    }

    public async Exec(env: string, sql: string): Promise<number>
    {
        const D = KubectlLoopDatabase
        const pod = K8sManifestBuilder.DatabaseOf(env) + D.PodOrdinalSuffix
        let stdout: string
        try
        {
            stdout = (await this.exec.Run(D.Kubectl, [D.ContextFlag, this.kubeContext, D.NamespaceFlag, K8sManifestBuilder.NamespaceOf(env), D.ExecVerb, pod, D.ArgsSeparator, D.Shell, D.ShellCommandFlag, D.PsqlScript, D.ScriptName, sql])).stdout
        }
        catch (err)
        {
            // The exec failure's message carries the whole command line, SQL included: report only psql's own ERROR lines.
            throw new Error(D.ExecFailedMessage + KubectlLoopDatabase.ErrorLinesOf(err instanceof Error ? err.message : String(err)))
        }
        return KubectlLoopDatabase.RowCountOf(stdout)
    }

    /** psql's `ERROR:` lines from a failure text, joined; never the command line or the statement. */
    public static ErrorLinesOf(text: string): string
    {
        const D = KubectlLoopDatabase
        return text.split(D.LinePattern).map(l => l.trim()).filter(l => l.startsWith(D.ErrorLinePrefix)).join(D.ErrorJoin)
    }

    /** The count in psql's last command tag (`INSERT 0 1` -> 1, `UPDATE 3` -> 3); 0 for a tag without one (`CREATE TABLE`). */
    public static RowCountOf(stdout: string): number
    {
        const match = KubectlLoopDatabase.CountPattern.exec(stdout.trimEnd())
        return match === null ? 0 : Number(match[1])
    }
}

/**
 * Reaches an environment server through a detached `kubectl port-forward` on a free loopback port, so the reach outlives the
 * orchestrator process (the e2e keeps using it between subcommands). The forward's pid and port are recorded beside the stack
 * descriptor; Open reuses a live one, Close stops it and forgets it.
 */
export class PortForwardLoopReach implements ILoopReach
{
    private static readonly Kubectl = 'kubectl'
    private static readonly ContextFlag = '--context'
    private static readonly NamespaceFlag = '-n'
    private static readonly PortForwardVerb = 'port-forward'
    private static readonly ServicePrefix = 'svc/'
    private static readonly AddressFlag = '--address'
    private static readonly Loopback = '127.0.0.1'
    private static readonly OriginPrefix = 'http://localhost:'
    private static readonly PortSep = ':'
    private static readonly RecordPrefix = 'forward-'
    private static readonly RecordSuffix = '.json'
    private static readonly PortFloor = 18100
    private static readonly ReadyDeadlineMs = 30_000
    private static readonly PollMs = 500
    private static readonly Utf8 = 'utf8'
    private static readonly SpawnFailedPrefix = 'kubectl port-forward could not start: '
    private static readonly NotReadyMessage = 'the port-forward to the environment did not open in time'
    private static readonly ConnectEvent = 'connect'
    private static readonly ErrorEvent = 'error'

    private readonly tree: ProcessTree

    public constructor(private readonly kubeContext: string, private readonly recordDir: string, exec: IExecFile = new NodeExecFile())
    {
        this.tree = new ProcessTree(exec)
    }

    public async Open(envName: string): Promise<string>
    {
        const R = PortForwardLoopReach
        const record = this.Read(envName)
        if (record !== undefined && await R.Listening(record.port))
        {
            return R.OriginPrefix + String(record.port)
        }
        // A record whose forward no longer answers is stale: stop whatever is left of it before opening a new one.
        await this.Close(envName)
        const port = await new PortAllocator(R.PortFloor, new NetPortProbe()).Allocate([])
        const child = spawn(R.Kubectl, [R.ContextFlag, this.kubeContext, R.NamespaceFlag, K8sManifestBuilder.NamespaceOf(envName), R.PortForwardVerb,
            R.ServicePrefix + K8sManifestBuilder.ServerDeploymentOf(envName), String(port) + R.PortSep + String(EnvironmentWorkloadFactory.ServerPort), R.AddressFlag, R.Loopback],
            { detached: true, stdio: 'ignore', windowsHide: true })
        let spawnError: Error | undefined
        child.once(R.ErrorEvent, err => { spawnError = err })
        child.unref()
        const deadline = Date.now() + R.ReadyDeadlineMs
        while (Date.now() < deadline && spawnError === undefined && child.exitCode === null)
        {
            if (await R.Listening(port))
            {
                // Recorded only once it answers, so a record always names a forward that worked.
                writeFileSync(this.RecordPath(envName), JSON.stringify({ pid: child.pid, port }), R.Utf8)
                return R.OriginPrefix + String(port)
            }
            await new Promise<void>(r => setTimeout(r, R.PollMs))
        }
        if (child.pid !== undefined && child.exitCode === null)
        {
            await this.tree.Kill(child.pid)
        }
        throw new Error(spawnError === undefined ? R.NotReadyMessage : R.SpawnFailedPrefix + spawnError.message)
    }

    public async Close(envName: string): Promise<void>
    {
        const R = PortForwardLoopReach
        const record = this.Read(envName)
        if (record === undefined)
        {
            return
        }
        // Only a forward that still answers on its recorded port is ours to stop; a dead one's pid may have been reused.
        if (await R.Listening(record.port))
        {
            await this.tree.Kill(record.pid)
        }
        rmSync(this.RecordPath(envName), { force: true })
    }

    private Read(envName: string): { pid: number; port: number } | undefined
    {
        const path = this.RecordPath(envName)
        return existsSync(path) ? JSON.parse(readFileSync(path, PortForwardLoopReach.Utf8)) as { pid: number; port: number } : undefined
    }

    private RecordPath(envName: string): string
    {
        return join(this.recordDir, PortForwardLoopReach.RecordPrefix + envName + PortForwardLoopReach.RecordSuffix)
    }

    private static Listening(port: number): Promise<boolean>
    {
        const R = PortForwardLoopReach
        return new Promise(resolve =>
        {
            const socket = createConnection({ host: R.Loopback, port })
            socket.once(R.ConnectEvent, () =>
            {
                socket.destroy()
                resolve(true)
            })
            socket.once(R.ErrorEvent, () => resolve(false))
        })
    }
}

/** The orchestrator's adapters over a running stack (stack.json): the owner session, kubectl database and reach. */
export class LoopStackComposition implements ILoopComposition
{
    private static readonly Utf8 = 'utf8'

    private constructor(
        public readonly envs: ILoopEnvironments,
        public readonly graphs: ILoopGraphs,
        public readonly database: ILoopDatabase,
        public readonly reach: ILoopReach,
        private readonly owner: LazyOwnerApi,
        private readonly secrets: readonly string[])
    {
    }

    public static FromStack(stack: LiveLoopStackDescriptor): LoopStackComposition
    {
        const C = LoopStackComposition
        const ownerPassword = readFileSync(stack.ownerPasswordFile, C.Utf8)
        // The operator password is still kept in the redaction set (stack.json carries it) though the loop no longer calls the operator.
        const operatorPassword = readFileSync(stack.operatorPasswordFile, C.Utf8)
        const owner = new LazyOwnerApi(stack.tenantPlaneOrigin, stack.ownerEmail, ownerPassword)
        return new LoopStackComposition(
            new TenantApiLoopEnvironments(owner),
            new StackLoopGraphs(owner),
            new KubectlLoopDatabase(stack.kubeContext),
            new PortForwardLoopReach(stack.kubeContext, dirname(stack.ownerPasswordFile)),
            owner,
            [ownerPassword, operatorPassword])
    }

    /** The stack passwords this composition read, for redaction. */
    public Secrets(): readonly string[]
    {
        return this.secrets
    }

    public async Close(): Promise<void>
    {
        await this.owner.Close()
    }
}
