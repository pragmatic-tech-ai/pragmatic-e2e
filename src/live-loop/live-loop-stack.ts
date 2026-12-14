/**
 * OPERATOR-RUN test stack for the Plexus runtime live-loop e2e (NOT a *.test.ts, never run by CI). It stands up what a
 * customer has on the Hosted path, apart from the developer's own data:
 *
 *   - the admin portals rebuilt (pragmatic-platform-admin's `portal`, pragmatic-tenant-admin's `tenant-portal`);
 *   - the console's own Postgres (a throwaway container on 127.0.0.1:55434);
 *   - the dev host (src/dev/dev-host.ts, class DevHost): the platform admin console (role `admin`, infra target `hosted`) on
 *     :7000 (operator) and :7002 (internal API, loopback), the platform edge on :7001 behind an https front on :7003, and the
 *     host agent enrolled with a dev host code, all started from the source of their repositories, state in the stack folder;
 *   - the clients ledger's entitlement statement for the e2e client (LiveLoopStackSeed);
 *   - one Hosted hive placed on that host through the customer path (DevHostHandle.PlaceHive: the local console's customer API,
 *     `start-enrolment` at level `hosted` for the local central login's customer admin, the host agent builds the kind cluster `pragmatic-hosted-<placement>`), Healthy;
 *   - the placement's owner sign-in and development CA, read from its cluster (the one-time password stays the owner's).
 *
 * `up --sign-in realm` (the default) resolves the realm the hive's console names in /desktop/console, so Plexus signs in
 * at the realm as the public client `plexus`; `up --sign-in transitional` skips it. `up` writes stack.json in the stack
 * folder (~/.pragmatic/e2e-stack, or PRAGMATIC_E2E_STACK_DIR) with addresses, emails and password FILE paths relative to
 * that folder, for the live-loop orchestrator and the Plexus spec: `tenantPlaneOrigin` is the placed hive's console origin
 * and `kubeContext` the placement's kube context. `down` stops the host agent, the edge, the console and the front, removes
 * the console's Postgres, deletes the placement's kind cluster and the stack folder. Passwords are written to files in the
 * stack folder only: never printed or logged.
 *
 *   npx tsx src/live-loop/live-loop-stack.ts up [--sign-in realm|transitional] | down
 *
 * The services run from the sibling checkouts under PRAGMATIC_E2E_REPOS_DIR (default: the folder this repository sits in),
 * each with its own `npm ci` done: pragmatic-platform-admin, pragmatic-platform-edge, pragmatic-tenant-admin (for its portal)
 * and pragmatic-host-agent. The stack is hermetic: it runs its own central-login issuer (a local OIDC issuer on :7004 with its
 * own development CA, which the console is configured to trust) and places the hive through the LOCAL console's customer API;
 * no request goes to a platform host (cabinet, login, agent, website).
 * Requires docker, kind, kubectl and helm where the host agent runs (WSL, Linux), free host ports 7000-7004, and the
 * Playwright Chromium browser.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RepositoryRoots } from '../stack/repository-roots.js'
import { DevHost, DevHostNames, type DevHostOptions, type PlacedHive } from '../dev/dev-host.js'
import { KindCliRunner } from '../dev/dev-host-adapters.js'
import { LoopbackPortProbe } from '../stack/loopback-port-probe.js'
import { HostedClusters } from '../journey/live/hosted-cluster.js'
import { NodeProcessRunner } from '../journey/live/process-runner.js'
import { LegAbort } from '../journey/waiter.js'
import { NodeExecFile } from '@pragmatic-tech-ai/pragmatic-kube'
import { ProcessTree } from './process-tree.js'
import { TlsLeafCertificate } from './tls-leaf-certificate.js'
import { type LiveLoopRealmSignIn, LiveLoopRealmSignInStep } from './live-loop-realm-sign-in.js'
import { LiveLoopSignIn, LiveLoopStackArgs } from './live-loop-stack-args.js'
import { type IEntitlementsLink, LiveLoopEntitlements } from './live-loop-entitlements.js'
import { EntitlementsLink } from '@pragmatic-tech-ai/pragmatic-entitlements-contract'

/** The files `up` writes or the stack's services keep, as LiveLoopStack.Descriptor names them. */
export type LiveLoopStackFiles = {
    readonly dataRoot: string
    readonly ownerPasswordFile: string
    readonly operatorPasswordFile: string
    readonly idpCaFile: string
    readonly idpCertFile: string
}

/** The placed Hosted hive as the descriptor names it. */
export type LiveLoopStackPlacement = {
    readonly hiveId: string
    /** The hive console's origin (scheme, host and port: the address Plexus and the orchestrator sign in at). */
    readonly consoleOrigin: string
    readonly kubeContext: string
    readonly placementId: string
    readonly ownerEmail: string
}

/**
 * What `up` hands the orchestrator and the Plexus spec; secrets are FILE paths, never values. On disk every file path is
 * relative to the descriptor's folder (forward slashes), so a reader on another OS view of the same folder (Windows reading
 * what `up` wrote in WSL) resolves it; ReadDescriptor answers them absolute.
 */
export type LiveLoopStackDescriptor = {
    platformAddress: string
    /** The placed hive's console origin (the in-hive console, since the co-hosted tenant plane is retired). */
    tenantPlaneOrigin: string
    tenant: string
    hive: string
    /** The placement's kube context (`kind-pragmatic-hosted-<placement>`). */
    kubeContext: string
    /** The placement's id: its kind cluster is `pragmatic-hosted-<placementId>`, which `down` deletes. */
    placementId?: string
    ownerEmail: string
    ownerPasswordFile: string
    operatorEmail: string
    operatorPasswordFile: string
    idpCaFile: string
    /** The IdP's server certificate: the e2e's browser IdP login trusts exactly its public key (no OS trust needed). */
    idpCertFile: string
    /** How the e2e signs in at the IdP: its login is a JavaScript page, so a (headless) browser. */
    idpLogin: string
    dataRoot: string
    /** How Plexus signs in. */
    signIn: LiveLoopSignIn
    /** realm: the tenant realm's issuer the console names (Plexus's authorize URL is on it). */
    realmIssuer?: string
    /** realm: a PEM bundle of the console's CA and the IdP's CA (Plexus's main process trusts both: NODE_EXTRA_CA_CERTS). */
    desktopCaFile?: string
}

/** The fixed names and test credentials of the stack (short fake emails). */
export class LiveLoopStackNames
{
    public static readonly ClientId = 'e2e-client'
    public static readonly TenantId = 'e2e'
    public static readonly OperatorEmail = 'op@t.io'
    public static readonly PlatformAddress = 'http://localhost:7000'
    public static readonly OperatorBase = 'http://127.0.0.1:7000'
    public static readonly InternalApiBase = 'http://127.0.0.1:7002'
    /** Where the stack keeps its state; a folder both sides read when the stack runs in WSL and Plexus on Windows. */
    public static readonly StackDirEnvVar = 'PRAGMATIC_E2E_STACK_DIR'
    public static readonly DefaultStackDir = join(homedir(), '.pragmatic', 'e2e-stack')
    public static readonly StackDir = LiveLoopStackNames.StackDirOf(process.env)
    public static readonly DescriptorFile = 'stack.json'
    /** The developer's GHCR read credential (`{ username, token }`); when present, platform admin's release catalogue uses it. */
    public static readonly ReleaseCredentialFile = join(homedir(), '.pragmatic', 'ghcr-read.json')
    public static readonly ReleaseCredentialEnvVar = 'PRAGMATIC_RELEASE_CREDENTIAL_FILE'

    /** The stack folder `env` names: PRAGMATIC_E2E_STACK_DIR (resolved) when set and not blank, else ~/.pragmatic/e2e-stack. */
    public static StackDirOf(env: NodeJS.ProcessEnv): string
    {
        const raw = env[LiveLoopStackNames.StackDirEnvVar]?.trim() ?? ''
        return raw === '' ? LiveLoopStackNames.DefaultStackDir : resolve(raw)
    }
}

/**
 * The stack's seed: the clients ledger's statement for the e2e client (clients are the ledger's; its limits admit one
 * tenant and one hive). Tenants and hives are not seeded: the hive is placed through the customer path (DevHostHandle.PlaceHive).
 */
export class LiveLoopStackSeed
{
    private static readonly ClientName = 'E2E Client'
    private static readonly FailedPrefix = 'seed step failed: '
    private static readonly StatusWord = ' status '

    public constructor(private readonly entitlements: IEntitlementsLink, private readonly now: () => Date = () => new Date())
    {
    }

    public async Seed(): Promise<void>
    {
        const S = LiveLoopStackSeed
        const delivered = await this.entitlements.PostStatement(LiveLoopEntitlements.Statement(LiveLoopStackNames.ClientId, S.ClientName, this.now()))
        if (delivered !== LiveLoopEntitlements.StatusOk)
        {
            throw new Error(S.FailedPrefix + EntitlementsLink.StatementsPath + S.StatusWord + String(delivered))
        }
    }
}

/** Runs one command in a directory and answers its exit code. */
export interface IPortalBuildRunner
{
    Run(command: string, args: readonly string[], cwd: string): Promise<number>
}

/** Runs npm through the shell (npm is a .cmd on Windows); the build output goes to this console. */
export class ShellPortalBuildRunner implements IPortalBuildRunner
{
    private static readonly ExitEvent = 'exit'
    private static readonly ErrorEvent = 'error'
    private static readonly InheritStdio = 'inherit'
    private static readonly FailedExit = 1

    public Run(command: string, args: readonly string[], cwd: string): Promise<number>
    {
        const R = ShellPortalBuildRunner
        return new Promise(done =>
        {
            const child = spawn(command, [...args], { cwd, shell: true, stdio: R.InheritStdio, windowsHide: true })
            child.on(R.ErrorEvent, () => done(R.FailedExit))
            child.on(R.ExitEvent, code => done(code ?? R.FailedExit))
        })
    }
}

/**
 * Rebuilds the two admin portals before the console starts. The console serves them from their `dist` folders, so
 * without this a stack serves whatever was last built (on 2026-11-14 a three-day-old tenant admin without the
 * catalog-backed roles editor).
 */
export class LiveLoopPortalBuild
{
    private static readonly Npm = 'npm'
    private static readonly BuildArgs: readonly string[] = ['run', 'build']
    private static readonly FailedPrefix = 'admin portal build failed: '
    private static readonly ExitWord = ' exited '

    public constructor(private readonly runner: IPortalBuildRunner = new ShellPortalBuildRunner())
    {
    }

    /** Builds each portal folder in order; the first failure stops it, naming the portal folder and the exit code. */
    public async Build(portalDirs: readonly string[]): Promise<void>
    {
        const P = LiveLoopPortalBuild
        for (const dir of portalDirs)
        {
            const code = await this.runner.Run(P.Npm, P.BuildArgs, dir)
            if (code !== 0)
            {
                throw new Error(P.FailedPrefix + basename(dir) + P.ExitWord + String(code))
            }
        }
    }
}

/** One service down stops: its pid file and, when it has them, the URL it answers while up and the port it holds. */
export interface LiveLoopServiceStop
{
    pidFile: string
    url?: string
    port?: number
}

/** The portal folders the stack rebuilds from their repositories (RepositoryRoots); the services themselves are DevHost's. */
export class LiveLoopServices
{
    public static readonly PlatformAdmin = 'pragmatic-platform-admin'
    public static readonly TenantAdmin = 'pragmatic-tenant-admin'
    public static readonly PortalDir = 'portal'
    public static readonly TenantPortalDir = 'tenant-portal'

    public constructor(private readonly roots: RepositoryRoots)
    {
    }

    /** The portal folders the stack rebuilds, platform admin first. */
    public PortalDirs(): readonly string[]
    {
        const S = LiveLoopServices
        return [join(this.roots.Of(S.PlatformAdmin), S.PortalDir), join(this.roots.Of(S.TenantAdmin), S.TenantPortalDir)]
    }
}

export class LiveLoopStack
{
    private static readonly UpVerb = LiveLoopStackArgs.UpVerb
    private static readonly DownVerb = 'down'
    private static readonly UsageMessage = LiveLoopStackArgs.Usage
    private static readonly Docker = 'docker'
    private static readonly ImageVerb = 'image'
    private static readonly InspectVerb = 'inspect'
    private static readonly PullVerb = 'pull'
    private static readonly RmVerb = 'rm'
    private static readonly ForceFlag = '-f'
    /** The console's own Postgres for the stack (A5): a throwaway container on host loopback, removed with its volume by down. */
    private static readonly ConsolePostgresImage = 'postgres:17.12-trixie'
    private static readonly ConsolePostgresContainer = 'pragmatic-e2e-postgres'
    private static readonly ConsolePostgresPublish = '127.0.0.1:55434:5432'
    private static readonly ConsolePostgresUrlPrefix = 'postgres://platform_admin:'
    private static readonly ConsolePostgresUrlSuffix = '@127.0.0.1:55434/platform_admin\n'
    private static readonly ConsolePostgresEnv = ['-e', 'POSTGRES_USER=platform_admin', '-e', 'POSTGRES_DB=platform_admin', '-e', 'POSTGRES_PASSWORD_FILE=/run/secrets/password']
    private static readonly ConsolePostgresPasswordMount = ':/run/secrets/password:ro'
    private static readonly ExecVerb = 'exec'
    private static readonly PgIsReady = ['pg_isready', '--host=127.0.0.1', '--quiet']
    private static readonly ConsolePostgresPasswordFileName = 'postgres-password'
    private static readonly ConsolePostgresUrlFileName = 'postgres-url'
    private static readonly ConsolePostgresNotReadyMessage = 'the console Postgres did not become ready in time'
    private static readonly PasswordBytes = 24
    private static readonly InternalSecretBytes = 32
    private static readonly HexEncoding = 'hex'
    private static readonly RunVerb = 'run'
    private static readonly DetachFlag = '-d'
    private static readonly NameFlag = '--name'
    private static readonly PublishFlag = '-p'
    private static readonly VolumeFlag = '-v'
    private static readonly RemoveVolumesFlag = '-v'
    private static readonly PidFileName = 'control-plane.pid'
    private static readonly EdgePidFileName = 'edge.pid'
    private static readonly TlsFrontPidFileName = 'tls-front.pid'
    private static readonly HostAgentPidFileName = 'host-agent.pid'
    private static readonly MarkerFileName = '.pragmatic-e2e-stack'
    private static readonly MarkerText = 'the live-loop stack folder: live-loop-stack.ts down deletes it\n'
    private static readonly NotAStackFolderPrefix = '[stack] kept (not a stack folder, no marker): '
    private static readonly EntitlementsSecretFileName = 'entitlements-link-secret'
    private static readonly OwnerPasswordFileName = 'owner-password'
    private static readonly OperatorPasswordFileName = 'operator-password'
    private static readonly IdpCaFileName = 'idp-ca.crt'
    private static readonly IdpCertFileName = 'idp-server.crt'
    private static readonly ConsoleCertFileName = 'console-server.crt'
    private static readonly DataDirName = 'data'
    private static readonly BrowserLogin = 'browser'
    private static readonly PingPath = '/api/ping'
    private static readonly HealthzPath = '/healthz'
    private static readonly PingDeadlineMs = 180_000
    private static readonly PollMs = 2_000
    private static readonly Utf8 = 'utf8'
    private static readonly PortableSeparator = '/'
    /** The descriptor's keys that hold file or folder paths (the optional ones only when present). */
    private static readonly FileKeys = ['ownerPasswordFile', 'operatorPasswordFile', 'idpCaFile', 'idpCertFile', 'dataRoot'] as const
    private static readonly OptionalFileKeys = ['desktopCaFile'] as const
    private static readonly EnvEntitlementsSecretFile = 'PRAGMATIC_ADMIN_ENTITLEMENTS_SECRET_FILE'
    /** Where the host agent keeps its state when it must not be the stack folder (WSL: a /mnt/c folder does not keep file modes). */
    public static readonly HostStateDirEnvVar = 'PRAGMATIC_E2E_HOST_STATE_DIR'
    private static readonly OwnerOnlyMode = 0o600
    private static readonly Redacted = '***'
    private static readonly TrailingSlash = /\/+$/
    private static readonly PortBusyPrefix = 'port '
    private static readonly PortBusySuffix = ' is in use (is another control plane, e.g. dev-up.sh, running?); stop it before bringing the e2e stack up'
    private static readonly AlreadyUpMessage = 'the e2e stack is already up (stack.json exists); run down first'
    private static readonly NoOwnerMessage = 'the placed hive has no owner sign-in Secret yet'
    private static readonly Steps = {
        Portals: '[stack] admin portals rebuilt (platform admin, tenant admin)',
        Postgres: '[stack] the console Postgres on 127.0.0.1:55434 (container pragmatic-e2e-postgres)',
        Host: '[stack] dev host: local central login :7004, console :7000 (infra target hosted), edge :7001 behind https :7003, host agent enrolled; waiting for its first capacity report',
        Seed: '[stack] seed: the e2e client\'s ledger statement',
        Place: '[stack] one Hosted hive placed through the local console\'s customer API (start-enrolment, level hosted) as the local central login\'s customer admin, waiting for Healthy',
        Owner: '[stack] the placement\'s owner sign-in and development CA read from its cluster',
        RealmSignIn: '[stack] realm sign-in: the hive console names its tenant realm in /desktop/console (Plexus signs in there as plexus)',
        Done: '[stack] up; descriptor written to ',
        Down: '[stack] down',
        Failed: '[stack] up failed; the host it started is stopped and the clusters it created removed',
    }

    private readonly exec = new NodeExecFile()
    private readonly secrets: string[] = []
    private readonly services: LiveLoopServices
    private readonly roots: RepositoryRoots

    public constructor(roots: RepositoryRoots = RepositoryRoots.FromEnvironment(process.env))
    {
        this.roots = roots
        this.services = new LiveLoopServices(roots)
    }

    public static async Main(): Promise<void>
    {
        const args = LiveLoopStackArgs.Parse(process.argv.slice(2))
        const stack = new LiveLoopStack()
        try
        {
            if (args.Verb === LiveLoopStack.UpVerb)
            {
                await stack.Up(args.SignIn)
            }
            else if (args.Verb === LiveLoopStack.DownVerb)
            {
                await stack.Down()
            }
            else
            {
                throw new Error(LiveLoopStack.UsageMessage)
            }
        }
        catch (err)
        {
            // Any failure (a Playwright sign-in error included) is redacted before it can reach the console.
            throw new Error(stack.Redact(err instanceof Error ? err.message : String(err)))
        }
    }

    /**
     * The release-catalogue setting the control plane starts with: an explicitly set PRAGMATIC_RELEASE_CREDENTIAL_FILE wins;
     * otherwise the developer's GHCR read credential when that file exists; otherwise nothing (Refresh then answers 409).
     */
    public static ReleaseEnv(env: NodeJS.ProcessEnv, exists: (path: string) => boolean = existsSync): NodeJS.ProcessEnv
    {
        const N = LiveLoopStackNames
        const explicit = env[N.ReleaseCredentialEnvVar]
        if (explicit !== undefined && explicit !== '')
        {
            return {}
        }
        return exists(N.ReleaseCredentialFile) ? { [N.ReleaseCredentialEnvVar]: N.ReleaseCredentialFile } : {}
    }

    public static DescriptorPath(): string
    {
        return join(LiveLoopStackNames.StackDir, LiveLoopStackNames.DescriptorFile)
    }

    /** The descriptor at `path` with its file paths absolute, resolved against that file's folder (absolute ones stay). */
    public static ReadDescriptor(path: string = LiveLoopStack.DescriptorPath()): LiveLoopStackDescriptor
    {
        const stored = JSON.parse(readFileSync(path, LiveLoopStack.Utf8)) as LiveLoopStackDescriptor
        return LiveLoopStack.MapFiles(stored, file => resolve(dirname(path), file))
    }

    /** Pure: the descriptor as written, every file path relative to `stackDir` with forward slashes. */
    public static Portable(descriptor: LiveLoopStackDescriptor, stackDir: string): LiveLoopStackDescriptor
    {
        return LiveLoopStack.MapFiles(descriptor, file => relative(stackDir, file).split(sep).join(LiveLoopStack.PortableSeparator))
    }

    private static MapFiles(descriptor: LiveLoopStackDescriptor, map: (file: string) => string): LiveLoopStackDescriptor
    {
        const out = { ...descriptor }
        for (const key of LiveLoopStack.FileKeys)
        {
            out[key] = map(descriptor[key])
        }
        for (const key of LiveLoopStack.OptionalFileKeys)
        {
            const file = descriptor[key]
            if (file !== undefined)
            {
                out[key] = map(file)
            }
        }
        return out
    }

    /** Pure: the dev host's options for this stack: its files in the stack folder, the console's release and ledger settings. */
    public static HostOptions(dataRoot: string, databaseUrlFile: string, operatorPasswordFile: string, entitlementsSecretFile: string, env: NodeJS.ProcessEnv): DevHostOptions
    {
        const L = LiveLoopStack
        const N = LiveLoopStackNames
        return {
            StackDir: N.StackDir,
            DataRoot: dataRoot,
            DatabaseUrlFile: databaseUrlFile,
            OperatorEmail: N.OperatorEmail,
            OperatorPasswordFile: operatorPasswordFile,
            ConsoleEnv: { ...L.ReleaseEnv(env), [L.EnvEntitlementsSecretFile]: entitlementsSecretFile },
            ...(L.HostStateDirOf(env) === undefined ? {} : { HostStateDir: L.HostStateDirOf(env) }),
            CustomerClientId: N.ClientId,
            CustomerAdminSubject: LiveLoopEntitlements.AdminSubject,
            CustomerAdminEmail: LiveLoopEntitlements.AdminEmail,
        }
    }

    /** The host agent's state directory `env` names (PRAGMATIC_E2E_HOST_STATE_DIR, when set and not blank). */
    public static HostStateDirOf(env: NodeJS.ProcessEnv): string | undefined
    {
        const raw = env[LiveLoopStack.HostStateDirEnvVar]?.trim() ?? ''
        return raw === '' ? undefined : raw
    }

    /**
     * Everything the dev host needs before it starts: the stack folder and its marker, a fresh operator password file, free
     * ports, the console's Postgres (a container this stack creates and `RemoveSupport` removes) and the entitlements link's
     * secret file. Answers the host's options.
     */
    public async PrepareHost(): Promise<DevHostOptions>
    {
        const L = LiveLoopStack
        const N = LiveLoopStackNames
        const dataRoot = join(N.StackDir, L.DataDirName)
        mkdirSync(dataRoot, { recursive: true })
        writeFileSync(join(N.StackDir, L.MarkerFileName), L.MarkerText, L.Utf8)
        // A fresh operator password per run (the console reads it from the file), never one in source.
        const operatorPassword = randomBytes(L.PasswordBytes).toString(L.HexEncoding)
        this.HoldSecret(operatorPassword)
        const operatorPasswordFile = join(N.StackDir, L.OperatorPasswordFileName)
        writeFileSync(operatorPasswordFile, operatorPassword, { encoding: L.Utf8, mode: L.OwnerOnlyMode })
        // A run that crashed during Up (before the descriptor was written) leaves this stack's own throwaway
        // Postgres container bound to its port, which RequireFreePorts would then reject. Clear our own container
        // first (best-effort, by its exact name) so a leftover from a crashed prior run self-heals.
        await this.RemoveSupport()
        await this.RequireFreePorts()
        // The host agent's identity is enrolled with ONE platform database: a state directory of an earlier run would be refused.
        L.ClearHostState(process.env)
        console.log(L.Steps.Postgres)
        const databaseUrlFile = await this.StartConsolePostgres()
        const entitlementsSecretFile = this.WriteSecret(L.EntitlementsSecretFileName)
        return L.HostOptions(dataRoot, databaseUrlFile, operatorPasswordFile, entitlementsSecretFile, process.env)
    }

    /** Removes the host agent's state directory this stack was told to keep apart (PRAGMATIC_E2E_HOST_STATE_DIR); the default one is in the stack folder. */
    public static ClearHostState(env: NodeJS.ProcessEnv): void
    {
        const dir = LiveLoopStack.HostStateDirOf(env)
        if (dir !== undefined)
        {
            rmSync(dir, { recursive: true, force: true })
        }
    }

    /** Removes the console's Postgres container (the one `PrepareHost` made, by its exact name) with its volume. */
    public async RemoveSupport(): Promise<void>
    {
        const L = LiveLoopStack
        for (const args of L.DownDockerSteps())
        {
            await this.BestEffort(() => this.exec.Run(L.Docker, args))
        }
    }

    public async Up(signIn: LiveLoopSignIn = LiveLoopSignIn.Realm): Promise<void>
    {
        const L = LiveLoopStack
        const N = LiveLoopStackNames
        if (existsSync(L.DescriptorPath()))
        {
            throw new Error(L.AlreadyUpMessage)
        }
        console.log(L.Steps.Portals)
        await new LiveLoopPortalBuild().Build(this.services.PortalDirs())

        const hostOptions = await this.PrepareHost()
        const dataRoot = hostOptions.DataRoot
        const operatorPasswordFile = hostOptions.OperatorPasswordFile
        const entitlementsSecretFile = hostOptions.ConsoleEnv[L.EnvEntitlementsSecretFile] as string

        console.log(L.Steps.Host)
        const host = await DevHost.Start(this.roots, hostOptions)
        try
        {
            console.log(L.Steps.Seed)
            await new LiveLoopStackSeed(LiveLoopEntitlements.FromSecretFile(N.InternalApiBase, entitlementsSecretFile)).Seed()

            console.log(L.Steps.Place)
            const placed = await host.PlaceHive(N.TenantId)

            console.log(L.Steps.Owner)
            const read = await this.ReadPlacement(placed)
            const ownerPasswordFile = join(N.StackDir, L.OwnerPasswordFileName)
            this.HoldSecret(read.OwnerPassword)
            writeFileSync(ownerPasswordFile, read.OwnerPassword, { encoding: L.Utf8, mode: L.OwnerOnlyMode })
            const idpCaFile = join(N.StackDir, L.IdpCaFileName)
            const idpCertFile = join(N.StackDir, L.IdpCertFileName)
            const consoleCertFile = join(N.StackDir, L.ConsoleCertFileName)
            writeFileSync(idpCaFile, read.DevCa, L.Utf8)
            writeFileSync(idpCertFile, read.IdpCertificate, L.Utf8)
            writeFileSync(consoleCertFile, read.ConsoleCertificate, L.Utf8)

            let realm: LiveLoopRealmSignIn | undefined
            if (signIn === LiveLoopSignIn.Realm)
            {
                console.log(L.Steps.RealmSignIn)
                // The hive's development CA signs both the console's and the IdP's certificates.
                realm = await LiveLoopRealmSignInStep.Resolve({ Origin: read.ConsoleOrigin, FrontCaFile: idpCaFile, FrontCertFile: consoleCertFile, IdpCaFile: idpCaFile, IdpCertFile: idpCertFile, StackDir: N.StackDir })
            }
            const placement: LiveLoopStackPlacement = { hiveId: placed.HiveId, consoleOrigin: read.ConsoleOrigin, kubeContext: placed.KubeContext, placementId: placed.PlacementId, ownerEmail: read.OwnerEmail }
            const descriptor = L.Descriptor({ dataRoot, ownerPasswordFile, operatorPasswordFile, idpCaFile, idpCertFile }, placement, signIn, realm)
            writeFileSync(L.DescriptorPath(), JSON.stringify(L.Portable(descriptor, N.StackDir), null, 2), L.Utf8)
            console.log(L.Steps.Done + L.DescriptorPath())
        }
        catch (error)
        {
            // Nothing is written to stack.json yet: stop what this run started (and the clusters it made) rather than leak them.
            console.log(L.Steps.Failed)
            await this.BestEffort(() => host.Stop())
            throw error
        }
    }

    /**
     * What the placed hive's cluster tells the stack: its owner's sign-in Secret, its development CA, and the certificates
     * its console and sign-in service present through the console port-forward.
     */
    private async ReadPlacement(placed: PlacedHive): Promise<{ OwnerEmail: string; OwnerPassword: string; DevCa: string; ConsoleOrigin: string; ConsoleCertificate: string; IdpCertificate: string }>
    {
        const L = LiveLoopStack
        const runner = new NodeProcessRunner()
        const hosted = new HostedClusters(runner, runner, undefined, new LegAbort()).For(placed.PlacementId)
        const owner = await hosted.Owner()
        if (owner === undefined)
        {
            throw new Error(L.NoOwnerMessage)
        }
        const consoleUrl = new URL(placed.ConsoleUrl)
        const idpHost = await hosted.IdpHost()
        const port = Number(consoleUrl.port)
        return {
            OwnerEmail: owner.Email,
            OwnerPassword: owner.Password,
            DevCa: await hosted.DevCa(),
            ConsoleOrigin: placed.ConsoleUrl.replace(L.TrailingSlash, ''),
            ConsoleCertificate: await TlsLeafCertificate.Fetch(port, consoleUrl.hostname),
            IdpCertificate: await TlsLeafCertificate.Fetch(port, idpHost ?? consoleUrl.hostname),
        }
    }

    /** Pure: the descriptor `up` writes: the stack's fixed names, the placed hive, its files, the sign-in mode and, in realm mode, the realm. */
    public static Descriptor(files: LiveLoopStackFiles, placement: LiveLoopStackPlacement, signIn: LiveLoopSignIn, realm: LiveLoopRealmSignIn | undefined): LiveLoopStackDescriptor
    {
        const N = LiveLoopStackNames
        return {
            platformAddress: N.PlatformAddress,
            tenantPlaneOrigin: placement.consoleOrigin,
            tenant: N.TenantId,
            hive: placement.hiveId,
            kubeContext: placement.kubeContext,
            placementId: placement.placementId,
            ownerEmail: placement.ownerEmail,
            ownerPasswordFile: files.ownerPasswordFile,
            operatorEmail: N.OperatorEmail,
            operatorPasswordFile: files.operatorPasswordFile,
            idpCaFile: files.idpCaFile,
            idpCertFile: files.idpCertFile,
            idpLogin: LiveLoopStack.BrowserLogin,
            dataRoot: files.dataRoot,
            signIn,
            ...(signIn === LiveLoopSignIn.Realm && realm !== undefined ? { realmIssuer: realm.realmIssuer, desktopCaFile: realm.desktopCaFile } : {}),
        }
    }

    /** The docker commands down runs, in order: the console's Postgres (with its anonymous volume). */
    public static DownDockerSteps(): readonly (readonly string[])[]
    {
        const L = LiveLoopStack
        return [[L.RmVerb, L.ForceFlag, L.RemoveVolumesFlag, L.ConsolePostgresContainer]]
    }

    /**
     * Best effort, every step on its own: stop the host agent, the front, the edge and the console, remove the console's
     * Postgres, delete the kind cluster of the descriptor's placement (exactly `pragmatic-hosted-<placementId>`, never another),
     * then the stack folder, but only when it is one (the default folder, or one holding the stack's marker): a mistyped
     * PRAGMATIC_E2E_STACK_DIR naming a parent folder is never wiped.
     */
    public async Down(): Promise<void>
    {
        const L = LiveLoopStack
        const N = LiveLoopStackNames
        console.log(L.Steps.Down)
        const cluster = LiveLoopStack.PlacementCluster(L.DescriptorPath())
        for (const stop of LiveLoopStack.StopPlan())
        {
            await this.StopService(stop)
        }
        for (const args of L.DownDockerSteps())
        {
            await this.BestEffort(() => this.exec.Run(L.Docker, args))
        }
        if (cluster !== undefined)
        {
            await this.BestEffort(() => new KindCliRunner().DeleteCluster(cluster))
        }
        await this.BestEffort(async () => new HostedClusters(new NodeProcessRunner(), new NodeProcessRunner()).Aliases.Remove())
        await this.BestEffort(async () => L.ClearHostState(process.env))
        if (LiveLoopStack.IsStackFolder(N.StackDir))
        {
            await this.BestEffort(async () => rmSync(N.StackDir, { recursive: true, force: true }))
        }
        else if (existsSync(N.StackDir))
        {
            console.log(L.NotAStackFolderPrefix + N.StackDir)
        }
    }

    /** The kind cluster the descriptor's placement made, or undefined when there is no descriptor or it names no placement. */
    public static PlacementCluster(descriptorPath: string): string | undefined
    {
        if (!existsSync(descriptorPath))
        {
            return undefined
        }
        const placement = (JSON.parse(readFileSync(descriptorPath, LiveLoopStack.Utf8)) as LiveLoopStackDescriptor).placementId
        return typeof placement === 'string' && placement.length > 0 ? DevHostNames.ClusterPrefix + placement : undefined
    }

    /**
     * Starts the console's Postgres (a fresh container, its password and URL files in the stack folder, owner-only) and
     * answers the URL file once the server accepts connections.
     */
    private async StartConsolePostgres(): Promise<string>
    {
        const L = LiveLoopStack
        const N = LiveLoopStackNames
        const password = randomBytes(L.PasswordBytes).toString(L.HexEncoding)
        this.HoldSecret(password)
        const passwordFile = join(N.StackDir, L.ConsolePostgresPasswordFileName)
        writeFileSync(passwordFile, password, { encoding: L.Utf8, mode: L.OwnerOnlyMode })
        await this.EnsureLocalImage(L.ConsolePostgresImage)
        await this.BestEffort(() => this.exec.Run(L.Docker, [L.RmVerb, L.ForceFlag, L.RemoveVolumesFlag, L.ConsolePostgresContainer]))
        await this.exec.Run(L.Docker, [L.RunVerb, L.DetachFlag, L.NameFlag, L.ConsolePostgresContainer, L.PublishFlag, L.ConsolePostgresPublish,
            ...L.ConsolePostgresEnv, L.VolumeFlag, passwordFile + L.ConsolePostgresPasswordMount, L.ConsolePostgresImage])
        const deadline = Date.now() + L.PingDeadlineMs
        let ready = false
        while (!ready && Date.now() < deadline)
        {
            try
            {
                await this.exec.Run(L.Docker, [L.ExecVerb, L.ConsolePostgresContainer, ...L.PgIsReady])
                ready = true
            }
            catch
            {
                await new Promise(res => setTimeout(res, L.PollMs))
            }
        }
        if (!ready)
        {
            throw new Error(L.ConsolePostgresNotReadyMessage)
        }
        const urlFile = join(N.StackDir, L.ConsolePostgresUrlFileName)
        writeFileSync(urlFile, L.ConsolePostgresUrlPrefix + password + L.ConsolePostgresUrlSuffix, { encoding: L.Utf8, mode: L.OwnerOnlyMode })
        return urlFile
    }

    /** A link's shared secret (32 random bytes, hex: the entitlements link's), in an owner-only file of the stack folder; never logged. */
    private WriteSecret(fileName: string): string
    {
        const L = LiveLoopStack
        const secret = randomBytes(L.InternalSecretBytes).toString(L.HexEncoding)
        this.HoldSecret(secret)
        const file = join(LiveLoopStackNames.StackDir, fileName)
        writeFileSync(file, secret, { encoding: L.Utf8, mode: L.OwnerOnlyMode })
        return file
    }

    /**
     * What down stops, in order: the host agent first (it holds the clusters), the front and the edge (both relay to the
     * console), then the console. The agent has no port: it is recognised by its pid being alive.
     */
    public static StopPlan(): readonly LiveLoopServiceStop[]
    {
        const L = LiveLoopStack
        const N = LiveLoopStackNames
        return [
            { pidFile: join(N.StackDir, L.HostAgentPidFileName) },
            { pidFile: join(N.StackDir, L.TlsFrontPidFileName), port: DevHostNames.ChannelTlsPort },
            { pidFile: join(N.StackDir, L.EdgePidFileName), url: DevHostNames.EdgeBase + L.HealthzPath, port: DevHostNames.AgentChannelPort },
            { pidFile: join(N.StackDir, L.PidFileName), url: N.OperatorBase + L.PingPath, port: DevHostNames.OperatorPort },
        ]
    }

    /**
     * Stops the service whose pid file names it, but only while it is still ours: it answers its URL, or (hung) still holds
     * its port, or (no URL, no port) its pid is alive. A dead one's pid may have been reused by another process.
     */
    private async StopService(stop: LiveLoopServiceStop): Promise<void>
    {
        const L = LiveLoopStack
        if (!existsSync(stop.pidFile))
        {
            return
        }
        const pid = Number(readFileSync(stop.pidFile, L.Utf8).trim())
        const ours = stop.url === undefined && stop.port === undefined
            ? L.IsAlive(pid)
            : (stop.url !== undefined && await L.Answers(stop.url)) || (stop.port !== undefined && !await new LoopbackPortProbe().Free(stop.port))
        if (ours)
        {
            await this.BestEffort(() => new ProcessTree(this.exec).Kill(pid))
        }
    }

    /** True when a process with `pid` exists (signal 0 sends nothing). */
    private static IsAlive(pid: number): boolean
    {
        try
        {
            process.kill(pid, 0)
            return true
        }
        catch
        {
            return false
        }
    }

    /** The stack's ports must be free: a control plane already listening (the developer's own) must never be seeded. */
    private async RequireFreePorts(): Promise<void>
    {
        const L = LiveLoopStack
        const probe = new LoopbackPortProbe()
        for (const port of [DevHostNames.OperatorPort, DevHostNames.InternalApiPort, DevHostNames.AgentChannelPort, DevHostNames.ChannelTlsPort, DevHostNames.CentralLoginPort])
        {
            if (!await probe.Free(port))
            {
                throw new Error(L.PortBusyPrefix + String(port) + L.PortBusySuffix)
            }
        }
    }

    /** True when `url` answers 2xx (the console's /api/ping, the edge's /healthz). */
    private static async Answers(url: string): Promise<boolean>
    {
        try
        {
            const response = await fetch(url)
            await response.text()
            return response.ok
        }
        catch
        {
            return false
        }
    }

    /** Holds a secret this run handles, so Redact hides it from any failure text. */
    public HoldSecret(secret: string): void
    {
        this.secrets.push(secret)
    }

    /** True when `dir` is a stack folder `down` may delete: the default one, or one holding the marker `up` writes. */
    public static IsStackFolder(dir: string): boolean
    {
        return resolve(dir) === resolve(LiveLoopStackNames.DefaultStackDir) || existsSync(join(dir, LiveLoopStack.MarkerFileName))
    }

    /** The text with every secret this run handled replaced by a placeholder. */
    public Redact(text: string): string
    {
        return this.secrets.reduce((out, secret) => secret === '' ? out : out.split(secret).join(LiveLoopStack.Redacted), text)
    }

    private async EnsureLocalImage(image: string): Promise<void>
    {
        const L = LiveLoopStack
        try
        {
            await this.exec.Run(L.Docker, [L.ImageVerb, L.InspectVerb, image])
        }
        catch
        {
            await this.exec.Run(L.Docker, [L.PullVerb, image])
        }
    }

    private async BestEffort(action: () => Promise<unknown>): Promise<void>
    {
        try
        {
            await action()
        }
        catch (err)
        {
            console.log((err as Error).message)
        }
    }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
{
    LiveLoopStack.Main().catch(err =>
    {
        console.error((err as Error).message)
        process.exitCode = 1
    })
}
