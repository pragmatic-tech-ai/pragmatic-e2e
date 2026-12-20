import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunLogger } from '../logging/run-logger.js';
import { CommandResult, CommandRunner } from './command-runner.js';
import { ParentTarget, ParentTargetGuard } from './parent-target.js';

/** Raised when the throwaway parent IdP cannot be started or does not become healthy. */
export class ThrowawayParentError extends Error
{
}

/** Settings of one throwaway parent. `PublicHost` is how the harness and the test tenant reach the container. */
export interface ThrowawayParentOptions
{
    RunId: string;
    /** The pragmatic-tenant-idp image (pin a tag or digest). */
    Image: string;
    /** Host name embedded in the parent's issuer and TLS certificate. Default `localhost`. */
    PublicHost?: string;
    /** Postgres image for the parent's own database. */
    PostgresImage?: string;
    HealthTimeoutMs?: number;
}

/** Container health as `docker inspect` reports it. */
enum Health
{
    Healthy = 'healthy',
    Unhealthy = 'unhealthy',
}

/**
 * A run-scoped, disposable `pragmatic-tenant-idp` (plus its own Postgres) started in docker on the
 * e2e hive for the length of one federated-login run and removed afterwards. It has nothing to do
 * with the production parent: its own database, its own dev CA, a random admin token, an address
 * the production-domain guard accepts. Everything it creates carries the run id and `Stop` removes
 * all of it, on every exit path.
 */
export class ThrowawayParentIdp
{
    public static readonly ImageEnvVar = 'PRAGMATIC_E2E_PARENT_IDP_IMAGE';
    public static readonly HostEnvVar = 'PRAGMATIC_E2E_PARENT_IDP_HOST';
    public static readonly DefaultImage = 'ghcr.io/pragmatic-tech-ai/pragmatic-tenant-idp:latest';
    private static readonly Docker = 'docker';
    private static readonly DefaultHost = 'localhost';
    private static readonly DefaultPostgresImage = 'postgres:16-alpine';
    private static readonly DefaultHealthTimeoutMs = 120_000;
    private static readonly HealthPollMs = 1_000;
    private static readonly IdpPort = 7100;
    private static readonly DataDir = '/workspace/pragmatic-tenant-idp/dist/data';
    private static readonly CaFile = `${ThrowawayParentIdp.DataDir}/tls/ca.crt`;
    private static readonly SecretsMount = '/run/secrets/e2e-parent';
    private static readonly NamePrefix = 'e2e-parent-';
    private static readonly SecretBytes = 24;
    private static readonly SecretFileMode = 0o644;
    private static readonly SecretDirMode = 0o755;

    private readonly name: string;
    private secretsDir: string | undefined;
    private started = false;

    public constructor(private readonly runner: CommandRunner, private readonly options: ThrowawayParentOptions)
    {
        this.name = ThrowawayParentIdp.NamePrefix + options.RunId.toLowerCase().replace(/[^a-z0-9]/g, '-');
    }

    /** Reads the image and host from the environment (image defaults to `:latest`; set a pinned tag for real runs). */
    public static OptionsFromEnv(runId: string, env: NodeJS.ProcessEnv = process.env): ThrowawayParentOptions
    {
        return {
            RunId: runId,
            Image: env[ThrowawayParentIdp.ImageEnvVar]?.trim() || ThrowawayParentIdp.DefaultImage,
            PublicHost: env[ThrowawayParentIdp.HostEnvVar]?.trim() || undefined,
        };
    }

    /** Starts postgres + the IdP, waits until healthy and returns the target. Cleans up if anything fails. */
    public async Start(log: RunLogger): Promise<ParentTarget>
    {
        const o = this.options;
        const host = o.PublicHost ?? ThrowawayParentIdp.DefaultHost;
        const port = await ThrowawayParentIdp.FreePort();
        const base = `https://${host}:${port}`;
        ParentTargetGuard.Check({ AdminUrl: base, PublicIssuerBase: base });
        this.started = true;
        try
        {
            const adminToken = randomBytes(ThrowawayParentIdp.SecretBytes).toString('hex');
            const dbPassword = randomBytes(ThrowawayParentIdp.SecretBytes).toString('hex');
            this.secretsDir = this.WriteSecrets(adminToken, dbPassword);
            const pg = `${this.name}-db`;
            await this.Docker(['network', 'create', this.name]);
            await this.Docker(['run', '-d', '--name', pg, '--network', this.name, '-e', `POSTGRES_PASSWORD=${dbPassword}`, o.PostgresImage ?? ThrowawayParentIdp.DefaultPostgresImage]);
            await this.Docker([
                'run', '-d', '--name', this.name, '--network', this.name,
                '-p', `${port}:${ThrowawayParentIdp.IdpPort}`,
                '-v', `${this.secretsDir}:${ThrowawayParentIdp.SecretsMount}:ro`,
                '-e', `PRAGMATIC_IDP_BASE_URL=${base}`,
                '-e', `PRAGMATIC_IDP_PORT=${ThrowawayParentIdp.IdpPort}`,
                '-e', 'PRAGMATIC_IDP_HOST=0.0.0.0',
                '-e', `PRAGMATIC_IDP_DATABASE_URL_FILE=${ThrowawayParentIdp.SecretsMount}/database-url`,
                '-e', `PRAGMATIC_IDP_ADMIN_TOKEN_REF_FILE=${ThrowawayParentIdp.SecretsMount}/admin-token`,
                o.Image,
            ]);
            await this.WaitHealthy();
            const ca = await this.Docker(['exec', this.name, 'cat', ThrowawayParentIdp.CaFile]);
            const target: ParentTarget = { AdminUrl: base, PublicIssuerBase: base, CaPem: ca.Stdout, AdminToken: adminToken };
            ParentTargetGuard.Check(target);
            log.Info('throwaway parent IdP up', { container: this.name, issuerBase: base });
            return target;
        }
        catch (e)
        {
            await this.Stop(log);
            throw e;
        }
    }

    /** Removes the containers, network and secret files. Idempotent; never throws. */
    public async Stop(log: RunLogger): Promise<void>
    {
        if (!this.started)
        {
            return;
        }
        this.started = false;
        const pg = `${this.name}-db`;
        for (const args of [['rm', '-f', '-v', this.name], ['rm', '-f', '-v', pg], ['network', 'rm', this.name]])
        {
            const r = await this.runner.Run(ThrowawayParentIdp.Docker, args);
            if (r.ExitCode !== 0)
            {
                log.Warn('throwaway parent cleanup step failed', { args: args.join(' '), stderr: r.Stderr.trim() });
            }
        }
        if (this.secretsDir !== undefined)
        {
            rmSync(this.secretsDir, { recursive: true, force: true });
            this.secretsDir = undefined;
        }
        log.Info('throwaway parent IdP removed', { container: this.name });
    }

    private WriteSecrets(adminToken: string, dbPassword: string): string
    {
        const dir = mkdtempSync(join(tmpdir(), 'e2e-parent-'));
        // mkdtemp creates the dir 0700; the parent IdP container's non-root user must traverse it to
        // read the mounted secrets, so widen it to SecretDirMode (chmod, since the dir already exists).
        chmodSync(dir, ThrowawayParentIdp.SecretDirMode);
        const pg = `${this.name}-db`;
        writeFileSync(join(dir, 'admin-token'), adminToken, { mode: ThrowawayParentIdp.SecretFileMode });
        writeFileSync(join(dir, 'database-url'), `postgres://postgres:${dbPassword}@${pg}:5432/postgres`, { mode: ThrowawayParentIdp.SecretFileMode });
        return dir;
    }

    private async WaitHealthy(): Promise<void>
    {
        const deadline = Date.now() + (this.options.HealthTimeoutMs ?? ThrowawayParentIdp.DefaultHealthTimeoutMs);
        for (;;)
        {
            const r = await this.runner.Run(ThrowawayParentIdp.Docker, ['inspect', '--format', '{{.State.Health.Status}}', this.name]);
            const status = r.Stdout.trim();
            if (status === Health.Healthy)
            {
                return;
            }
            if (status === Health.Unhealthy || Date.now() > deadline)
            {
                const logs = await this.runner.Run(ThrowawayParentIdp.Docker, ['logs', '--tail', '40', this.name]);
                throw new ThrowawayParentError(`throwaway parent IdP did not become healthy (status '${status}'): ${logs.Stderr.trim().slice(-800)}`);
            }
            await new Promise<void>((resolve) => setTimeout(resolve, ThrowawayParentIdp.HealthPollMs));
        }
    }

    private async Docker(args: string[]): Promise<CommandResult>
    {
        const r = await this.runner.Run(ThrowawayParentIdp.Docker, args);
        if (r.ExitCode !== 0)
        {
            throw new ThrowawayParentError(`docker ${args[0]} failed: ${r.Stderr.trim().slice(0, 400)}`);
        }
        return r;
    }

    private static FreePort(): Promise<number>
    {
        return new Promise((resolve, reject) =>
        {
            const server = createServer();
            server.once('error', reject);
            server.listen(0, '127.0.0.1', () =>
            {
                const address = server.address();
                const port = typeof address === 'object' && address !== null ? address.port : 0;
                server.close(() => resolve(port));
            });
        });
    }
}
