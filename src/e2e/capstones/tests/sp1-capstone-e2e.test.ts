import { test } from 'node:test'

/**
 * SP1 capstone: generate a per-concept CRUD app, configure roles live, admin CRUD + reader RBAC denial.
 *
 * Named skip. Every assertion runs over a runtime-environment WebSocket and the admin JSON-RPC (CreateAccount,
 * GrantRole, SetSecurityModel) on that socket, against an in-process Docker bring-up: an in-process bundle generated
 * for a single local-mode environment with NO security model, a docker run of the pragmatic-server:sp1 image, a
 * provisioned-secrets bearer login at /auth/login, a direct WebSocket on a published host port, and a browser-login
 * cookie for the served-app render. The two-runtime backend seam provisions kind and standing environments only (no
 * Docker backend), and a provisioned environment's handle carries the tenant console, realm issuer and platform edge,
 * not a runtime WebSocket or app URL nor a bundle bearer login. The server runtime's tenant/environment API does not
 * expose per-concept security-model configuration or app data writes, so the role-config and RBAC-denial assertions are
 * not separately reachable either. The Docker composition retired to the console repo; see retired-to-console-repo.md.
 * Reinstating this needs the environment endpoint (WebSocket URL + app URL) and an owner-token route on the handle.
 * The generated-app builder (sp1-app-builder.ts) is kept for that reinstatement.
 */
class Sp1Capstone
{
    public static readonly Title = 'SP1 capstone: generate a per-concept CRUD app, configure roles live, admin CRUD + reader RBAC denial'
    public static readonly SkipReason = 'SKIP sp1-capstone: the backend seam provisions kind/standing only (no Docker backend), the environment handle exposes no runtime WS/app URL, and no tenant/env API route configures per-concept security or writes app data; Docker bring-up retired to pragmatic-platform-admin'
}

console.log(Sp1Capstone.SkipReason)
test(Sp1Capstone.Title, { skip: Sp1Capstone.SkipReason }, () =>
{
})
