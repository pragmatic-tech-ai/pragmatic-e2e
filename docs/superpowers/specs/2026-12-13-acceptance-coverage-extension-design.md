# Acceptance-Coverage Extension — Design

**Status:** design, pending owner approval. Supersedes the scope note
`2026-12-13-acceptance-coverage-extension-scope.md`. Corrected 2026-12-13 after a
builder-check against the code (findings folded in below). Plan + build follow
approval.

**Goal:** reinstate the `sp0`, `sp1` and `security` acceptance as two-runtime
journeys — server runtime for backend/admin assertions, client runtime for the
authoring/app drive — with no in-process console composition and no
`pragmatic-tenant-plane`.

## Why / intent

The migration parked all three acceptance as honest `test.skip`s because each
drives a **deployed application** inside a provisioned environment. This extension
grows the harness's public, black-box surface just enough to drive — and assert
against — a real app the acceptance deployed. The acceptance are the only coverage
of the full **author → deploy → serve → secure → CRUD** loop.

## Recon that grounds this design (done 2026-12-13, builder-check verified)

- **Most of the server-side surface already exists.** `ILoopEnvironments` /
  `TenantApiLoopEnvironments` (`src/runtime/server/loop-environments.ts`) already
  exposes `AdminCreateAccount`, `AdminGrantRole`, `AdminGetSecurityModel`,
  `AdminSetSecurityModel`, `AdminGetSecurityCatalog` — real tenant-API routes,
  already exercised by `LoopOrchestrator.SecureRuntime` / `Provision`. So "security-
  model config" and "account creation" are **not new routes** — the work is wiring
  them into the acceptance scenario. This makes sp0/sp1 materially smaller than the
  original scope implied.
- **The per-env runtime endpoint is reachable, but via a runtime side-effect, not
  a static address.** `PortForwardLoopReach.Open(env)`
  (`src/live-loop/loop-stack-adapters.ts`) spawns a detached `kubectl port-forward`
  to the env's server Service (`ServerDeploymentOf(env)` : `ServerPort` 8080) on a
  loopback port from floor 18100, needs the `kubeContext`, returns the port only
  after `Open`, writes a `forward-<env>.json` record, and must be `Close`d at
  teardown. The runtime **WS** URL additionally needs the `environmentId` that
  `ILoopEnvironments.Create`/`LoopEnvironment.environmentId` returns.
- **DTO ownership:** `SecurityModelDto` / `SecurityRoleDto` / `SecurityCatalogDto`
  are e2e-owned in `src/runtime/wire/wire-types.ts`. `RuntimeReaderSecurity`
  (the `.Secured(...)` DTO builder) is **not** e2e-owned — it is the accepted
  vendored reach imported from `repos/pragmatic-platform-admin/src/runtime-reader-security.js`
  (identity+protocol only, the same residual `loop-orchestrator.ts` already uses).
  This design re-uses that existing import; it adds no new console-internals reach.
- The Plexus runtime-live-loop already authors → publishes → serves apps against
  this stack lineage, with a served-app browser sign-in (cookie/browser-login) and
  CRUD over the runtime. sp0's browser proof and gap-3a reuse that proven path.

## Owner decisions (resolved 2026-12-13)

- **Gap 3 — app deploy: BOTH paths.** (a) author-via-Plexus (client runtime drives
  Plexus author → publish → deploy, the real authoring loop) and (b) a deploy API
  (server runtime). `ILoopGraphs.Promote(sourceEnv, graph, targetEnv)` (already in
  the live-loop) is a third, dev→runtime promotion path the `security` acceptance's
  dev-env/upgrade steps use; it counts under (b).
- **Security scope: FULL tier-1 breadth (option B)** — see the coverage caveat and
  the one open decision below.

## Goals / non-goals / anti-goals

- **Goals:** sp0, sp1, security run as two-runtime journeys asserting against a
  really-deployed app; both deploy seams; everything black-box.
- **Non-goals:** no in-process console/engine composition; no new `tenant-plane`
  dependency; no change to the migrated suites or the generation cutover.
- **Anti-goals:** a acceptance that "passes" by asserting against harness-fabricated
  state; a harness route no real product endpoint backs (fail rule below).

## Constraints

- Install with `${CI_TOKEN}`; run on the hive (`E2E_BACKEND=kind`). OOP / Allman /
  PascalCase-public / no-inline-literals.
- Secret material stays as private temp-file **paths** on the handle/creds.
- **Route-honesty fail rule:** every server-runtime route the harness calls must
  back a real env-server/platform endpoint. Where a capability's route does not
  exist, the step stays a named `test.skip` with a one-line reason and the gap is
  filed as a **product request**, not faked. The plan verifies each route first.

## The capabilities (and where each lands — corrected)

1. **Runtime app endpoint** → provisioned, not static. On the `ServerRuntimeProvisioner`
   path (the one the acceptance use — it `Create`s the env, so a namespace exists to
   forward to), `Provision` opens `PortForwardLoopReach` and puts the resulting app
   URL + runtime-WS (from the reach origin + `environmentId`) on `EnvironmentHandle`;
   `Teardown` `Close`s it. Needs `kubeContext` + `environmentId` threaded through
   (neither is on `KindStackDescriptor`/`Mint` today — the real wiring). The bare
   `KindStackBackend.Provision` default-"e2e" path is not the acceptance path.
2. **Env access token** → clarified: a per-env **account** (`AdminCreateAccount` +
   login at the env server's `/auth/login`), not a tenant-owner bearer. `Mint`
   yields the account's token/password as a file path. Reader + ungranted secondary
   accounts (for RBAC denial) come the same way — `LoopOrchestrator.Provision`
   already creates them.
3. **App deploy** → (a) client-runtime Plexus authoring journey; (b) server-runtime
   deploy/`Promote`. The `sp1`/`hello` app builders under `src/e2e/acceptance/`
   already produce bundles; the plan confirms which route consumes them.
4. **Security-model config + roles** → **reuse** `ILoopEnvironments.AdminSetSecurityModel`
   / `AdminGrantRole` / `AdminGetSecurityModel` / `AdminGetSecurityCatalog` (exist;
   used by `SecureRuntime`). Work = expose to the acceptance scenario, not a new client.
5. **App-data CRUD** → admin CRUD + reader path over the runtime, grounded in the
   live-loop's existing runtime data path; the plan pins HTTP vs the existing
   `ws-channel-client`/`agentic-client` WS surface.

## Security full-breadth coverage — ONE OPEN DECISION FOR THE OWNER

Full tier-1 breadth (HR, projects, edges, CRM connectors, upgrade, dev-env) includes
steps with **no black-box route today**: team-member/group **injection** (local IdP
registrar + group store), `ListSecurityChanges` security-change **reads**, connector
**credential** setup (CRM), and role-override-**survives-upgrade** (needs deploying a
second app version). Under the fail rule these cannot be reinstated black-box as the
harness stands. So "full breadth" needs a call:

- **(i) Honest-partial** *(recommended)*: reinstate every security step that has a real
  route now; named-skip the rest with a one-line reason and file each as a product
  request (routes env-server/platform must expose). The exhaustive in-process version
  already lives in the console repos per the retirement manifest, so coverage isn't lost
  — it's relocated until the routes exist.
- **(ii) Build the missing routes first**: add those env-server/platform endpoints
  before reinstating `security` fully. Much larger; pulls in engine/platform work
  outside e2e and outside this thread's scope.

## Approach, per layer

- **Backend seam** (`src/runtime/backend/*`): thread `kubeContext` + `environmentId`
  through so the provisioner can open the reach and build the app/WS URLs; the standing
  backend needs its own app-URL env var (or the acceptance are kind-only — plan decides).
- **Server runtime** (`src/runtime/server/*`): expose the existing `ILoopEnvironments`
  admin/security/account methods + a runtime data-CRUD surface to the acceptance scenario;
  deploy-API/`Promote` client for gap 3b.
- **Client runtime** (`src/runtime/client/*`): new Plexus legs for author → publish →
  deploy (gap 3a) and a served-app browser proof (reusing the live-loop sign-in);
  today the client runtime exposes only `LaunchAgainst` + the `IPlexusSurface`/leg
  seam, so these are new legs — the plan specs them.
- **Scenario**: `Run` composes provision → client-drive → teardown; acceptance slot in
  as `body` callbacks once the handle/minter carry the app endpoint + account token.
  Teardown closes the port-forward and deletes created accounts as well as the env.

## Build slices

1. **sp0** — endpoint (cap 1) + account token (cap 2) + deploy (cap 3, authoring path)
   + a served-app browser render. Proves the app-endpoint lifecycle; first.
2. **sp1** — + reuse security-model/grant (cap 4) + app-data CRUD + reader denial
   (cap 5). Mostly wiring existing routes.
3. **security** — full tier-1 breadth per the owner's (i)/(ii) decision; last.

## What's left to the builder

- Per cap 3b/5: confirm the exact deploy + data route/DTO before writing the client
  (fail rule); the plan pins these.
- Exact `environmentId`/`kubeContext` threading and the `Mint` shape (second `Mint`
  vs richer `ProvisionedEnvironment`) — local interface calls, builder's choice.
- The new Plexus legs for authoring+deploy and the served-app browser proof — specced
  in the plan against the live-loop's proven served-app path.

## Not changed by this document

The migrated suites, the generation cutover, and the parked acceptance' `test.skip`s
stay as they are until the plan is approved and each gap closes.
