import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Evidence } from '../../journey/evidence.js'
import type { JourneyContext } from '../../journey/journey-context.js'
import { JourneyDependency } from '../../journey/journey-dependency.js'
import { JourneyPath } from '../../journey/journey-path.js'
import { EnvironmentSetupLeg } from '../../journey/legs/environment-setup-leg.js'
import { JourneyKeys } from '../../journey/legs/journey-keys.js'
import { PlexusLeg } from '../../journey/legs/plexus-leg.js'
import { OwnerSignIn, type IEngineCluster, type IEngineClusterSource } from '../../journey/live/engine-secrets.js'
import { JourneyIdentity } from '../../journey/live/journey-identity.js'
import type { IPrivilegedReachSource, IProcessExecutor } from '../../journey/live/process-runner.js'
import type { IJourneyClock } from '../../journey/waiter.js'
import type { Credentials } from './credentials.js'
import type { ILegRunner } from './leg-runner.js'

/** The engine cluster the caller's credentials stand for: the Owner from the password file, the CA from the CA file. */
class CredentialCluster implements IEngineCluster
{
    private static readonly Encoding = 'utf8'

    public constructor(private readonly credentials: Credentials)
    {
    }

    public async Owner(): Promise<OwnerSignIn | undefined>
    {
        const password = readFileSync(this.credentials.PasswordFile, CredentialCluster.Encoding)
        return new OwnerSignIn(this.credentials.OwnerEmail, password)
    }

    public async DevCa(): Promise<string>
    {
        return readFileSync(this.credentials.CaFile, CredentialCluster.Encoding)
    }
}

class CredentialClusterSource implements IEngineClusterSource
{
    public constructor(private readonly credentials: Credentials)
    {
    }

    public For(_context: JourneyContext): IEngineCluster
    {
        return new CredentialCluster(this.credentials)
    }
}

/** Where and how the real leg runs. */
export class PlexusLegRunnerOptions
{
    public constructor(
        /** The Plexus checkout (its apps/plexus folder holds the journey spec). */
        public readonly PlexusRepo: string,
        public readonly Executor: IProcessExecutor,
        public readonly Evidence: Evidence,
        /** The hive's privileged reach (the 443 forward), when the caller needs one. */
        public readonly Reach: IPrivilegedReachSource | undefined = undefined,
        public readonly Clock: IJourneyClock | undefined = undefined)
    {
    }
}

/** Production runner: wires the credentials into the existing PlexusLeg, which launches Plexus (Electron under Xvfb on the hive). */
export class PlexusLegRunner implements ILegRunner
{
    private static readonly IdentityDomain = 'client-runtime.invalid'
    private static readonly SeedBytes = 32
    private static readonly FixedEnvironment = 'the Plexus journey spec selects the fixed environment "%s"; the handle names: '

    public constructor(private readonly options: PlexusLegRunnerOptions, private readonly platformAddress: string, private readonly issuerCarriesPort: boolean)
    {
    }

    public async Run(context: JourneyContext, credentials: Credentials): Promise<void>
    {
        const R = PlexusLegRunner
        const o = this.options
        const requested = context.Require(JourneyKeys.Environment)
        if (requested !== EnvironmentSetupLeg.Environment)
        {
            throw new Error(R.FixedEnvironment.replace('%s', EnvironmentSetupLeg.Environment) + requested)
        }
        // The leg's identity parameter is unused by Run; the Owner sign-in comes from the credentials.
        const identity = new JourneyIdentity(JourneyPath.Hosted, R.IdentityDomain, randomBytes(R.SeedBytes).toString('hex'))
        const leg = new PlexusLeg(new CredentialClusterSource(credentials), identity, o.Executor, o.Evidence, JourneyDependency.HostedPlacement, undefined, this.platformAddress, o.PlexusRepo, o.Reach, o.Clock, this.issuerCarriesPort)
        await leg.Run(context)
    }
}
