import { CabinetDomainsPage } from '../drivers/cabinet-domains-page.js'
import { CabinetHivesPage } from '../drivers/cabinet-hives-page.js'
import { CabinetPage } from '../drivers/cabinet-page.js'
import { CabinetTenantsPage } from '../drivers/cabinet-tenants-page.js'
import { CentralLoginPage } from '../drivers/central-login-page.js'
import { CustomerSession } from '../drivers/customer-session.js'
import type { IJourneyBrowser } from '../drivers/journey-browser.js'
import { PaddleCheckout } from '../drivers/paddle-checkout.js'
import { WebsitePage } from '../drivers/website-page.js'
import type { Evidence } from '../evidence.js'
import type { JourneyConfig } from '../journey-config.js'
import { JourneyDependency } from '../journey-dependency.js'
import type { IJourneyLeg } from '../journey-leg.js'
import { JourneyPath } from '../journey-path.js'
import { CentralAccount } from '../live/central-account.js'
import { ConsoleTrust, type IConsoleTrust } from '../live/console-trust.js'
import { CustomerCluster, CustomerReachSource } from '../live/customer-cluster.js'
import { FixedEngineClusterSource } from '../live/engine-secrets.js'
import { HostedClusters, HostedEngineClusterSource } from '../live/hosted-cluster.js'
import type { JourneyIdentity } from '../live/journey-identity.js'
import { NodeProcessRunner, type IProcessExecutor, type IProcessRunner, type IProcessStarter } from '../live/process-runner.js'
import { LegAbort, type Waiter } from '../waiter.js'
import { LazyJourneyDns } from '../live/journey-dns.js'
import { RelayedConsoleTrust } from '../live/relayed-console-trust.js'
import { NodeRelayedNetwork, type IRelayedNetwork } from '../live/relayed-network.js'
import { AuthoritativeDnsPoller, NodeAuthoritativeDns, type IAuthoritativeDns } from '../live/authoritative-dns.js'
import { DirectHive } from '../live/direct-hive.js'
import { IngressServiceSimulator } from '../live/ingress-service-simulator.js'
import { DirectInstallAndEnrolLeg } from './direct-install-and-enrol-leg.js'
import { DirectProofLeg } from './direct-proof-leg.js'
import { RelayedInstallAndEnrolLeg } from './relayed-install-and-enrol-leg.js'
import { RelayedProofLeg } from './relayed-proof-leg.js'
import { DomainLeg } from './domain-leg.js'
import { InstallAndEnrolLeg } from './install-and-enrol-leg.js'
import { PlaceHostedLeg } from './place-hosted-leg.js'
import { PayLeg } from './pay-leg.js'
import { DeployGraphsLeg } from './deploy-graphs-leg.js'
import { PlexusLeg } from './plexus-leg.js'
import { EnvironmentSetupLeg } from './environment-setup-leg.js'
import { RegisterLeg, type IUncleanedRuns } from './register-leg.js'
import { TenantLeg } from './tenant-leg.js'
import { VisitLeg } from './visit-leg.js'

/** What a path's legs are built from. */
export class JourneyLegInputs
{
    public constructor(
        public readonly Config: JourneyConfig,
        public readonly Browser: IJourneyBrowser,
        public readonly Identity: JourneyIdentity,
        public readonly CampaignCode: string | undefined,
        public readonly Uncleaned: IUncleanedRuns,
        public readonly Waiter: Waiter,
        public readonly Evidence: Evidence,
        public readonly Abort: LegAbort = new LegAbort(),
        public readonly Runner: IProcessRunner = new NodeProcessRunner(),
        public readonly Trust: IConsoleTrust = new ConsoleTrust(),
        public readonly Starter: IProcessStarter = new NodeProcessRunner(),
        public readonly Executor: IProcessExecutor = new NodeProcessRunner(),
        public readonly PlexusRepo: string | undefined = process.env.PRAGMATIC_PLEXUS_REPO,
        public readonly Network: IRelayedNetwork = new NodeRelayedNetwork(),
        public readonly Dns: IAuthoritativeDns = new NodeAuthoritativeDns(DirectHive.Zone))
    {
    }
}

/**
 * A path's legs in run order (the plan's Design table): legs 1–4 drive the live public edge; the rest hold their
 * place as pending legs with the dependencies that will make them runnable. Legs 5a (customer cluster: install,
 * enrol, an environment intent; C3.4) and 5b (Hosted) are the path's own.
 */
export class JourneyLegs
{
    public static For(path: JourneyPath, inputs: JourneyLegInputs): IJourneyLeg[]
    {
        const D = JourneyDependency
        const config = inputs.Config
        const loginHost = new URL(config.CentralIssuer).host
        const cabinet = new CabinetPage(config.CabinetUrl, inputs.Waiter)
        const login = new CentralLoginPage(loginHost, inputs.Waiter)
        const session = new CustomerSession(inputs.Browser, cabinet, login, inputs.Identity, loginHost, inputs.Waiter)
        const hostedClusters = new HostedClusters(inputs.Runner, inputs.Starter, undefined, inputs.Abort)
        const customerCluster = new CustomerCluster(inputs.Runner, config.CustomerCluster, inputs.Abort)
        if (path === JourneyPath.Relayed)
        {
            // A customer relayed-hive-subdomain hive: enrol, then prove the public name, the tunnel and its recovery. The
            // frontdoor's addresses are the edge host's (the agent channel and the hive subdomains share the frontdoor).
            return [
                new VisitLeg(inputs.Browser, new WebsitePage(config.WebsiteUrl, config.CabinetUrl), inputs.Evidence),
                new RegisterLeg(session, cabinet, login, new CentralAccount(config.CentralIssuer), inputs.Identity, inputs.CampaignCode, inputs.Uncleaned, inputs.Waiter, inputs.Evidence),
                new PayLeg(session, cabinet, new PaddleCheckout(inputs.Waiter), inputs.Identity, config.PlanName, inputs.Waiter, inputs.Evidence),
                new TenantLeg(new CabinetTenantsPage(session, cabinet, inputs.Waiter), inputs.Evidence),
                new RelayedInstallAndEnrolLeg(inputs.Browser, new CabinetHivesPage(session, cabinet, inputs.Browser, inputs.Waiter), customerCluster, new RelayedConsoleTrust(), inputs.Waiter, inputs.Evidence),
                new RelayedProofLeg(customerCluster, inputs.Network, new URL(config.EdgeUrl).hostname, inputs.Waiter, inputs.Evidence),
            ]
        }
        if (path === JourneyPath.Direct)
        {
            // A customer direct hive-subdomain hive: enrol, then prove the platform re-points its public record when the ingress
            // address the agent reports changes. The record is read at the zone's authoritative servers, never a caching resolver.
            const dns = new AuthoritativeDnsPoller(inputs.Dns, inputs.Waiter)
            return [
                new VisitLeg(inputs.Browser, new WebsitePage(config.WebsiteUrl, config.CabinetUrl), inputs.Evidence),
                new RegisterLeg(session, cabinet, login, new CentralAccount(config.CentralIssuer), inputs.Identity, inputs.CampaignCode, inputs.Uncleaned, inputs.Waiter, inputs.Evidence),
                new PayLeg(session, cabinet, new PaddleCheckout(inputs.Waiter), inputs.Identity, config.PlanName, inputs.Waiter, inputs.Evidence),
                new TenantLeg(new CabinetTenantsPage(session, cabinet, inputs.Waiter), inputs.Evidence),
                new DirectInstallAndEnrolLeg(inputs.Browser, new CabinetHivesPage(session, cabinet, inputs.Browser, inputs.Waiter), customerCluster, new RelayedConsoleTrust(), inputs.Waiter, inputs.Evidence, dns),
                new DirectProofLeg(new IngressServiceSimulator(inputs.Runner, customerCluster.Context), dns, inputs.Evidence),
            ]
        }
        const hive = path === JourneyPath.Hosted
            ? new PlaceHostedLeg(session, inputs.Runner, inputs.Waiter, inputs.Evidence, hostedClusters, inputs.Trust)
            : new InstallAndEnrolLeg(inputs.Browser, new CabinetHivesPage(session, cabinet, inputs.Browser, inputs.Waiter), customerCluster, inputs.Trust, inputs.Waiter, inputs.Evidence)
        const engine = path === JourneyPath.Hosted
            ? new HostedEngineClusterSource(hostedClusters)
            : new FixedEngineClusterSource(customerCluster)
        const hiveDependency = path === JourneyPath.Hosted ? D.HostedPlacement : D.CustomerCluster
        // The domain leg verifies a custom email domain; the Hosted (b) proof does not need it (the staff local
        // account needs no verified domain), so it is left off the Hosted path until its cabinet selectors are proven.
        const domain: IJourneyLeg[] = path === JourneyPath.Hosted
            ? []
            : [new DomainLeg(new CabinetDomainsPage(session, cabinet, inputs.Waiter), new LazyJourneyDns(config), inputs.Evidence)]
        // Plexus (realm-native deploy) and the graph read-back run on every path. The customer idp advertises its realm
        // on the console port (:28443, served by kind directly), so PlexusLeg carries that port in the issuer; the
        // CustomerReachSource also exposes :443 on loopback as a safety net for a node process that assumes the bare port.
        const later: IJourneyLeg[] = path === JourneyPath.Hosted
            ? [
                new PlexusLeg(engine, inputs.Identity, inputs.Executor, inputs.Evidence, hiveDependency, hostedClusters.Aliases, config.EdgeUrl, inputs.PlexusRepo, undefined, inputs.Waiter.Clock),
                new DeployGraphsLeg(inputs.Browser, engine, inputs.Trust, inputs.Waiter, inputs.Evidence, hiveDependency),
            ]
            : [
                new PlexusLeg(engine, inputs.Identity, inputs.Executor, inputs.Evidence, hiveDependency, undefined, config.EdgeUrl, inputs.PlexusRepo, new CustomerReachSource(customerCluster, inputs.Starter), inputs.Waiter.Clock, true),
                new DeployGraphsLeg(inputs.Browser, engine, inputs.Trust, inputs.Waiter, inputs.Evidence, hiveDependency),
            ]
        return [
            new VisitLeg(inputs.Browser, new WebsitePage(config.WebsiteUrl, config.CabinetUrl), inputs.Evidence),
            new RegisterLeg(session, cabinet, login, new CentralAccount(config.CentralIssuer), inputs.Identity, inputs.CampaignCode, inputs.Uncleaned, inputs.Waiter, inputs.Evidence),
            new PayLeg(session, cabinet, new PaddleCheckout(inputs.Waiter), inputs.Identity, config.PlanName, inputs.Waiter, inputs.Evidence),
            new TenantLeg(new CabinetTenantsPage(session, cabinet, inputs.Waiter), inputs.Evidence),
            hive,
            ...domain,
            new EnvironmentSetupLeg(inputs.Browser, engine, inputs.Trust, inputs.Waiter, inputs.Evidence, hiveDependency),
            ...later,
        ]
    }
}
