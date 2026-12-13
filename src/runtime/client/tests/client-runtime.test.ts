import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { JourneyContext } from '../../../journey/journey-context.js'
import { JourneyKeys, JourneyState } from '../../../journey/legs/journey-keys.js'
import { EnvironmentSetupLeg } from '../../../journey/legs/environment-setup-leg.js'
import { ProcessResult, type IProcessExecutor, type ProcessOptions } from '../../../journey/live/process-runner.js'
import { Evidence, EvidenceFilter } from '../../../journey/evidence.js'
import { ClientRuntime } from '../client-runtime.js'
import { Credentials } from '../credentials.js'
import { EnvironmentHandle } from '../environment-handle.js'
import type { ILegRunner } from '../leg-runner.js'
import { PlexusLegRunner, PlexusLegRunnerOptions } from '../plexus-leg-runner.js'

const Issuer = 'https://idp-acme.hives.pragmatic-tech.ai/realms/acme'
const ConsoleUrl = 'https://acme-ab2c.hives.pragmatic-tech.ai:28444/'
const Edge = 'https://agent.pragmatic-tech.ai'
const Email = 'owner@acme.pragmatic-tech.ai'
const Password = 'owner-initial-pw-123'

class Vars
{
    public static readonly OwnerEmail = 'PLEXUS_E2E_OWNER_EMAIL'
    public static readonly OwnerPasswordFile = 'PLEXUS_E2E_OWNER_PASSWORD_FILE'
    public static readonly DesktopCaFile = 'PLEXUS_E2E_DESKTOP_CA_FILE'
    public static readonly RealmIssuer = 'PLEXUS_E2E_REALM_ISSUER'
    public static readonly PlatformAddress = 'PLEXUS_E2E_PLATFORM_ADDRESS'
    public static readonly Environment = 'PLEXUS_JOURNEY_ENVIRONMENT'
    public static readonly ConsoleAddress = 'PLEXUS_JOURNEY_CONSOLE_ADDRESS'
}

class Files
{
    public readonly Folder = mkdtempSync(join(tmpdir(), 'client-runtime-test-'))
    public readonly PasswordFile = join(this.Folder, 'pw')
    public readonly CaFile = join(this.Folder, 'ca.pem')

    public constructor()
    {
        writeFileSync(this.PasswordFile, Password)
        writeFileSync(this.CaFile, 'PEM-BODY')
    }

    public Credentials(): Credentials
    {
        return new Credentials(Email, this.PasswordFile, this.CaFile)
    }

    public Dispose(): void
    {
        rmSync(this.Folder, { recursive: true, force: true })
    }
}

class RecordingRunner implements ILegRunner
{
    public Seen: { Values: Record<string, string | undefined>, Credentials: Credentials } | undefined
    public constructor(private readonly signIn: boolean, private readonly fail: boolean = false)
    {
    }

    public async Run(_env: EnvironmentHandle, context: JourneyContext, credentials: Credentials): Promise<void>
    {
        const keys = [JourneyKeys.ConsoleUrl, JourneyKeys.ConsoleHost, JourneyKeys.IdpHost, JourneyKeys.Tenant, JourneyKeys.Environment]
        this.Seen = { Values: Object.fromEntries(keys.map(key => [key, context.Get(key)])), Credentials: credentials }
        if (this.fail)
        {
            throw new Error('leg failed')
        }
        if (this.signIn)
        {
            context.Set(JourneyKeys.PlexusState, JourneyState.PlexusSignedIn)
        }
    }
}

class FakeExecutor implements IProcessExecutor
{
    public Env: Readonly<Record<string, string | undefined>> = {}
    public PasswordText = ''
    public CaText = ''

    public async Execute(_program: string, _argv: readonly string[], options: ProcessOptions | undefined): Promise<ProcessResult>
    {
        this.Env = options!.Env
        this.PasswordText = readFileSync(this.Env[Vars.OwnerPasswordFile]!, 'utf8')
        this.CaText = readFileSync(this.Env[Vars.DesktopCaFile]!, 'utf8')
        return new ProcessResult(0, 'ok', '')
    }
}

class NoSleep
{
    public Now(): number
    {
        return 0
    }

    public async Sleep(): Promise<void>
    {
    }
}

describe('client runtime', () =>
{
    const handle = (): EnvironmentHandle => new EnvironmentHandle(EnvironmentSetupLeg.Environment, ConsoleUrl, Issuer, Edge)

    it('test_client_runtime_signs_in_and_reads_environment', async () =>
    {
        const files = new Files()
        try
        {
            const runner = new RecordingRunner(true)
            const session = await new ClientRuntime(runner).LaunchAgainst(handle(), files.Credentials())
            assert.deepEqual(runner.Seen!.Values, {
                [JourneyKeys.ConsoleUrl]: ConsoleUrl,
                [JourneyKeys.ConsoleHost]: 'acme-ab2c.hives.pragmatic-tech.ai',
                [JourneyKeys.IdpHost]: 'idp-acme.hives.pragmatic-tech.ai',
                [JourneyKeys.Tenant]: 'acme',
                [JourneyKeys.Environment]: EnvironmentSetupLeg.Environment,
            })
            assert.equal(runner.Seen!.Credentials.PasswordFile, files.PasswordFile)
            session.AssertSignedIn()
            session.AssertEnvironmentRequested()
        }
        finally
        {
            files.Dispose()
        }
    })

    it('surfaces a leg that did not sign in through the session assertions', async () =>
    {
        const files = new Files()
        try
        {
            const session = await new ClientRuntime(new RecordingRunner(false)).LaunchAgainst(handle(), files.Credentials())
            assert.throws(() => session.AssertSignedIn(), /did not reach the signed-in state/)
            assert.throws(() => session.AssertEnvironmentRequested(), /did not reach the signed-in state/)
        }
        finally
        {
            files.Dispose()
        }
    })

    it('propagates a leg failure out of LaunchAgainst', async () =>
    {
        const files = new Files()
        try
        {
            await assert.rejects(new ClientRuntime(new RecordingRunner(true, true)).LaunchAgainst(handle(), files.Credentials()), /leg failed/)
        }
        finally
        {
            files.Dispose()
        }
    })

    it('rejects an environment named differently from the one the spec selects', async () =>
    {
        const files = new Files()
        try
        {
            const other = new EnvironmentHandle('staging', ConsoleUrl, Issuer, Edge)
            const runner = new PlexusLegRunner(new PlexusLegRunnerOptions('/repos/plexus', new FakeExecutor(), new Evidence(files.Folder, new EvidenceFilter([], [])), undefined, new NoSleep()))
            await assert.rejects(new ClientRuntime(runner).LaunchAgainst(other, files.Credentials()), /fixed environment/)
        }
        finally
        {
            files.Dispose()
        }
    })

    it('the production runner hands the PlexusLeg the realm issuer, owner and private files', async () =>
    {
        const files = new Files()
        try
        {
            const executor = new FakeExecutor()
            const runner = new PlexusLegRunner(new PlexusLegRunnerOptions('/repos/plexus', executor, new Evidence(files.Folder, new EvidenceFilter([], [])), undefined, new NoSleep()))
            const session = await new ClientRuntime(runner).LaunchAgainst(handle(), files.Credentials())
            assert.equal(executor.Env[Vars.RealmIssuer], Issuer)
            assert.equal(executor.Env[Vars.OwnerEmail], Email)
            assert.equal(executor.Env[Vars.Environment], EnvironmentSetupLeg.Environment)
            assert.equal(executor.Env[Vars.ConsoleAddress], ConsoleUrl)
            assert.equal(executor.PasswordText, Password)
            assert.equal(executor.CaText, 'PEM-BODY')
            assert.ok(!Object.values(executor.Env).includes(Password), 'the password is never an environment value')
            session.AssertEnvironmentRequested()
        }
        finally
        {
            files.Dispose()
        }
    })

    it('uses the per-launch platform edge, a ported issuer, and trims a newline from the password file', async () =>
    {
        const files = new Files()
        try
        {
            writeFileSync(files.PasswordFile, Password + '\n')
            const executor = new FakeExecutor()
            const runtime = new ClientRuntime(new PlexusLegRunner(new PlexusLegRunnerOptions('/repos/plexus', executor, new Evidence(files.Folder, new EvidenceFilter([], [])), undefined, new NoSleep())))
            await runtime.LaunchAgainst(handle(), files.Credentials())
            assert.equal(executor.Env[Vars.PlatformAddress], Edge)
            assert.equal(executor.PasswordText, Password, 'the newline is trimmed before the leg hands Plexus the password')
            const ported = new EnvironmentHandle(EnvironmentSetupLeg.Environment, ConsoleUrl, 'https://idp-acme.hives.pragmatic-tech.ai:28444/realms/acme', 'https://other-edge.example')
            await runtime.LaunchAgainst(ported, files.Credentials())
            assert.equal(executor.Env[Vars.PlatformAddress], 'https://other-edge.example')
            assert.equal(executor.Env[Vars.RealmIssuer], ported.RealmIssuer)
        }
        finally
        {
            files.Dispose()
        }
    })

    it('Credentials never stringify their paths and the session has no driver for post-sign-in actions yet', async () =>
    {
        const files = new Files()
        try
        {
            const creds = files.Credentials()
            assert.ok(!JSON.stringify(creds).includes(files.PasswordFile))
            assert.ok(!String(creds).includes(Email))
            const session = await new ClientRuntime(new RecordingRunner(true)).LaunchAgainst(handle(), creds)
            await assert.rejects(session.OpenGraph(), /no post-sign-in driver/)
        }
        finally
        {
            files.Dispose()
        }
    })

    it('EnvironmentHandle rejects a non-realm issuer', () =>
    {
        assert.throws(() => new EnvironmentHandle('journey', ConsoleUrl, 'https://idp.example/', Edge), /realm issuer/)
    })
})
