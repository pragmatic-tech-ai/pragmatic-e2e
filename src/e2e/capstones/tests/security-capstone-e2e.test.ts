import { test } from 'node:test'

/**
 * Platform security capstone (spec 2026-11-11 section 9 and 5; S4 Task 14).
 *
 * Named skip. The subject is the environment server's tier-1 data-plane security model (business-unit depth, secured
 * fields, manual/synced team members, sharing, hidden edges, connector credentials, role overrides surviving a package
 * upgrade, deploy security-change reports, a dev environment's creator administering it). Every assertion runs against
 * an in-process EnvironmentFixture/PragmaticServer, real PragmaticClients, the admin JSON-RPC (ListTeamMembers,
 * GetSecurityModel, ListSecurityChanges) and pragmatic/app/deploy, with state injected through the local IdP registrar,
 * group store and fixture seeding; the section 9.5 case adds an in-process Docker environment bring-up (BundleBuilder
 * generate, bundle bearer login, direct runtime WebSocket). The two-runtime backend seam provisions kind and standing
 * environments only, its handle carries the tenant console, realm issuer and platform edge but no runtime WebSocket or
 * app URL nor a bundle login, and the server runtime exposes no route that configures per-concept security models,
 * writes app data, deploys an application, or reads team/security-change admin state. The tenant-console session and
 * owner-reset routes that ARE reachable are already covered by the console tests (console-owner-resets.test.ts), and
 * there is no kubectl probe in this file. The composition retired to the environment-server repo and platform-admin;
 * see retired-to-console-repo.md. Reinstating this needs the environment endpoint (WebSocket URL + app URL), an
 * owner-token route on the handle, and security-model / app-deploy routes on the server runtime.
 */
class SecurityCapstone
{
    public static readonly Title = 'platform security capstone (spec section 9, S4 Task 14)'
    public static readonly SkipReason = 'SKIP security-capstone: the subject is the in-process environment-server tier-1 security model (EnvironmentFixture + admin wire + data clients) and an in-process Docker bring-up; the backend seam exposes no runtime WS/app URL or bundle login and the server runtime has no route for security-model config, app deploy/data writes or team/security-change admin; retired to the environment server and pragmatic-platform-admin'
}

console.log(SecurityCapstone.SkipReason)
test(SecurityCapstone.Title, { skip: SecurityCapstone.SkipReason }, () =>
{
})
