# Acceptance-Coverage Extension — Scope

**Status:** scope only. Design + plan + build follow owner approval. This document
names what the two-runtime harness must grow to reinstate the three acceptance
journeys that are currently parked as honest `test.skip`s.

**Goal:** reinstate `sp0`, `sp1`, and `security` acceptance as two-runtime journeys
(server runtime for backend assertions, client runtime for the authoring/app drive),
with no in-process console composition and no tenant-plane.

## Why the acceptance are parked

During the migration all three acceptance became named-skips, not because their
assertions are unmigratable in principle, but because every one of them drives a
**deployed application** inside a provisioned environment — and the harness
deliberately exposes only console/platform surfaces. Concretely, each acceptance's
journey needs one or more capabilities the harness does not yet provide:

| Acceptance | What it exercises | Capability it needs |
|----------|-------------------|---------------------|
| `sp0` | a remote app deploys to a runtime env; a browser renders a live env value | app-deploy into the env; the env's **app URL / runtime endpoint**; owner auth |
| `sp1` | generate a per-concept CRUD app; configure roles live; admin CRUD + reader RBAC denial | the above **plus** a per-concept **security-model config** route and an **app-data CRUD** route |
| `security` | tier-1 access-control acceptance (HR, projects, edges, CRM connectors, upgrade, dev-env) over the admin wire + data clients | the above, exercised across many concepts/teams, plus **security-change admin** |

Today `EnvironmentHandle` carries only `ConsoleUrl` / `RealmIssuer` /
`PlatformAddress`. `ICredentialMinter` mints console/realm credentials, not an
env-**owner** runtime token. There is no app-deploy, no runtime app endpoint, no
security-model route, and no app-data route anywhere in `src/runtime/*`.

## The five gaps (and where each lands)

1. **Runtime app endpoint.** `EnvironmentHandle` must expose the provisioned
   environment's app URL and runtime WebSocket, so the client runtime (and a
   browser proof) can reach the deployed app. Lands on `EnvironmentHandle`
   (both backends: the kind-stack descriptor and the standing-hive env vars must
   carry it).

2. **Env-owner token.** A credential-minter that yields an **owner bearer** for the
   env's runtime/admin JSON-RPC, not just console/realm sign-in. Extends
   `ICredentialMinter` (a second mint, or a richer `ProvisionedEnvironment`).

3. **App deploy.** A black-box way to deploy the generated app bundle into the
   provisioned env — the honest analog of the retired in-process
   `BundleBuilder.Generate`. Two candidate shapes: (a) a server-runtime/platform
   API route that accepts the bundle; (b) the client runtime driving Plexus to
   author + publish + deploy. Prefer (b) where it exercises the real authoring
   path; fall back to (a) where no UI path exists.

4. **Security-model config.** A server-runtime route to set a per-concept security
   model and grant roles live (the honest analog of `AdminSetSecurityModel` /
   `GrantRole`). The DTO builder already exists e2e-side
   (`RuntimeReaderSecurity.Secured`, identity+protocol only); this gap is the
   **route that applies it**, which the server runtime does not expose today.

5. **App-data CRUD.** A route (or runtime-WS surface) for admin create/read/update/
   delete against the deployed app's data, plus the reader-role path, so the RBAC
   fail-closed and denial assertions can run black-box.

## Approach (per layer)

- **Backend seam** (`src/runtime/backend/*`): the kind-stack `up` and the standing
  backend must surface the env's app endpoint + owner token in their descriptors
  (`realmIssuer`-style additions). This is the load-bearing change — gaps 1 and 2
  depend on the stack actually publishing an app endpoint a test can reach.
- **Server runtime** (`src/runtime/server/*`): add thin API clients for security-
  model config (gap 4) and app-data CRUD (gap 5), grounded in the real
  env-server/platform routes — and only where those routes exist. Where a route
  genuinely does not exist, that stays a named-skip and the gap is a product
  request, not a harness one.
- **Client runtime** (`src/runtime/client/*`): drive the authoring + deploy journey
  (gap 3b) and the browser proof against the app endpoint from gap 1.
- **Scenario**: `Run` already composes provision → client drive → teardown; the
  acceptance slot in as `body` callbacks once the handle/minter carry the new fields.

## Per-acceptance reinstatement

- **sp0**: needs gaps 1–3 only (deploy + app endpoint + owner token + browser render).
  The cheapest to reinstate; a good first slice that proves the app-endpoint path.
- **sp1**: gaps 1–5 (adds security-model config + app-data CRUD + RBAC denial).
- **security**: gaps 1–5 exercised broadly; reinstate last, once sp1's primitives hold.

## Out of scope / open questions for the owner

- **Does the backend seam's kind stack actually publish a reachable per-env app
  endpoint today?** If not, gap 1 is partly a product/stack change, not just a
  harness one. This is the first thing to verify before committing to a plan.
- Gap 3 shape: author-via-Plexus (client runtime) vs a deploy API. Preference?
- Whether `security`'s full tier-1 breadth is worth reinstating in e2e, or whether
  a reduced smoke of the security path suffices (the retired in-process version
  lives in the console repos per the retirement manifest).
- Priority/sequencing against other work — this is a sizable extension (new backend
  descriptors, new server-runtime routes, a client authoring+deploy journey).

## Not changed by this document

The migrated suites, the generation cutover, and the parked acceptance' current
`test.skip`s stay exactly as they are until a plan is approved. Reinstating a
acceptance is gated on the corresponding gaps closing.
