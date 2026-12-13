import { test } from 'node:test'

/**
 * SP0 capstone: a remote app deploys to a Docker runtime environment and a browser renders a live environment value.
 *
 * Named skip. The subject was the Docker bring-up itself: an in-process bundle generated for a single local-mode
 * environment (provisioned-secrets bearer login at /auth/login, browser-login cookie route, direct WebSocket on a
 * published host port) running in the pragmatic-server:sp0 image. The two-runtime backend seam provisions kind and
 * standing environments only (there is no Docker backend), and a provisioned environment's handle carries the tenant
 * console, realm issuer and platform edge, not a runtime WebSocket or app URL nor a bundle bearer login. The Docker
 * composition retired to the console repo; see retired-to-console-repo.md. Reinstating the deploy-then-browser-render
 * assertion needs the environment endpoint (WebSocket URL + app URL) and an owner-token route exposed on the handle.
 */
class Sp0Capstone
{
    public static readonly Title = 'SP0 capstone: a remote app deploys to a Docker runtime environment and a browser renders a live environment value'
    public static readonly SkipReason = 'SKIP sp0-capstone: the backend seam provisions kind/standing only (no Docker backend) and the environment handle exposes no runtime WS/app URL; Docker bring-up retired to pragmatic-platform-admin'
}

console.log(Sp0Capstone.SkipReason)
test(Sp0Capstone.Title, { skip: Sp0Capstone.SkipReason }, () =>
{
})
