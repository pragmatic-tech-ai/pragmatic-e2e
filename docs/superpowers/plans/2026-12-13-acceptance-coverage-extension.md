# Acceptance-Coverage Extension Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** reinstate the `sp0`, `sp1` and `security` acceptance as two-runtime journeys that assert against a really-deployed app, growing the harness's public surface (and one new product route) per the approved design.

**Architecture:** the server runtime provisions a kind env and now also opens its per-env runtime endpoint (via the existing `PortForwardLoopReach`) and mints a per-env account token; the client runtime authors+deploys via Plexus and renders the served app; acceptance slot into `Scenario.Run` as `body` callbacks. Most admin/security routes already exist (`ILoopEnvironments.Admin*`) and are used as-is; the genuinely-missing pieces are built properly in env-server + the sibling platform-admin tenant-api — a connector-credential secret store + route, and a synced-group injection store + route.

**Tech Stack:** TypeScript, `tsx --test`; Playwright/Electron (client runtime); kind/helm stack via `E2E_BACKEND=kind` on the hive.

**Spec:** `docs/superpowers/specs/2026-12-13-acceptance-coverage-extension-design.md`

## Global Constraints

- No `pragmatic-tenant-plane` dependency; no in-process console/engine composition. The only accepted cross-repo reach is the existing `repos/pragmatic-platform-admin/src/runtime-reader-security.js` import (identity+protocol only), already used by `loop-orchestrator.ts`. Add no new console-internals import.
- **Develop the genuinely-missing pieces (owner decision ii), no workarounds:** build a real synced-group injection store/route (not `GroupRoleMap` mapping) and real connector-credential secret storage (not the existing mode-selector key). Routes that genuinely already exist — security-changes read, team-members read, security-model/grant/account, deploy + deploy-token, graph promote — are simply *used* (that is not a workaround). Do not invent parallel versions of those.
- **New routes land in the SIBLING repos**, not the vendored copy: `D:\architecture-agent\pragmatic-env-server` and `D:\architecture-agent\pragmatic-platform-admin`. (`pragmatic-e2e/repos/pragmatic-platform-admin/src` has no tenant-api and is NOT the live source.)
- **Route-honesty fail rule:** every server-runtime route the harness calls must back a real endpoint. Where a acceptance step needs a route that does not exist and this plan does not add it, that step stays a named `test.skip` with a one-line reason and is filed as a product request — never faked.
- Secret material (account token/password, connector creds, deploy token) stays as private temp-file **paths** on the handle/creds; never inline or logged.
- OOP, Allman braces, PascalCase public members/interfaces, no inline string literals (hoist to `private static readonly`). Run tests on the hive (`hive.cmd run --wsl pragmatic-e2e`); install with `${NODE_AUTH_TOKEN}=${CI_TOKEN}`.

## Review Focus

- **Reach lifecycle:** the app URL is known only after `PortForwardLoopReach.Open` (per-env, detached process, `forward-<env>.json` record); every provision that opens it must `Close` it at teardown, on success and failure alike — assert no leaked kubectl process / record after `Scenario.Run`.
- **Teardown completeness:** created accounts (owner + reader + ungranted) and the env are deleted even when the body throws; teardown deletes only what the run created.
- **Reader RBAC denial is fail-closed:** the denial assertion must confirm an actual authorization error (not an empty result or a transport error) for the reader/ungranted principal.
- **Route honesty:** each `security` step maps to a real route — built in Tasks 7 (connector creds), 7b (synced-group injection) and 9 (upgrade), or pre-existing. A *planned* skip for a missing route is a plan defect to surface, not an accepted outcome; never a silent pass against fabricated state.
- **Cross-repo build order:** the new env-server + platform-admin routes (Task 7 connector-creds, Task 7b synced-group injection) must build and be reachable before the e2e client that calls them (Tasks 7/7b before Task 8's wrappers and Task 10's CRM/synced-group steps).

---

## Slice sp0 — deployed app + browser render

### Task 1: Per-env runtime endpoint on the handle

**Files:**
- Modify: `src/runtime/scenario.ts` (`EnvironmentHandle`: add `AppUrl`, `RuntimeWsUrl`)
- Modify: `src/runtime/server/*` provisioner path (`ServerRuntimeProvisioner.Provision`/`Teardown`) to open/close the reach
- Modify: `src/runtime/backend/kind-stack-backend.ts` + `backend-select.ts` (thread `kubeContext`; surface `environmentId`)
- Test: `src/runtime/tests/environment-handle-endpoint.test.ts`

**Interfaces:**
- Consumes: `PortForwardLoopReach(kubeContext, recordDir).Open(env): Promise<string>` (returns `http://localhost:<port>`) / `.Close(env)`; `ILoopEnvironments.Create → LoopEnvironment.environmentId`; `LoopOrchestrator.WsUrlOf(origin, environmentId)` pattern for the WS URL.
- Produces: `EnvironmentHandle.AppUrl: string`, `EnvironmentHandle.RuntimeWsUrl: string`.

- [ ] Step 1: Write the failing test — a provisioner (with a fake reach returning a known origin + a fake `Create` returning a known `environmentId`) yields a handle whose `AppUrl` is the reach origin and `RuntimeWsUrl` is the WS form; teardown calls `reach.Close(env)` exactly once.
- [ ] Step 2: Run it; expect FAIL (fields/behavior absent).
- [ ] Step 3: Add `AppUrl`/`RuntimeWsUrl` to `EnvironmentHandle`; in `ServerRuntimeProvisioner.Provision` open the reach after `Create` and build the two URLs; in `Teardown` close it (idempotent, swallow "already closed"). Thread `kubeContext` from the descriptor and `environmentId` from `Create`.
- [ ] Step 4: Run it; expect PASS.
- [ ] Step 5: Commit.

### Task 2: Per-env account-token mint

**Files:**
- Modify: `src/runtime/scenario.ts` (`ICredentialMinter` / `Credentials`: add the env account token path)
- Modify: the minter impl under `src/runtime/server/*`
- Test: `src/runtime/tests/account-token-mint.test.ts`

**Interfaces:**
- Consumes: `ILoopEnvironments.AdminCreateAccount(name, {email, principalId, password})`; the env server `/auth/login` (via the runtime endpoint from Task 1).
- Produces: `Credentials` carries an `AccountTokenFile` (private temp-file path) for the env account; a helper to mint a secondary (reader / ungranted) account on demand.

- [ ] Step 1: Failing test — minting creates an account and writes its token to a temp-file path on `Credentials`; a second mint yields a distinct reader account path; nothing is logged in cleartext.
- [ ] Step 2: Run; expect FAIL.
- [ ] Step 3: Implement the mint (create account, login at `/auth/login` against `AppUrl`, write token to a temp file; path on `Credentials`). Reader/ungranted via the same path with no grant.
- [ ] Step 4: Run; expect PASS.
- [ ] Step 5: Commit.

### Task 3: Server-runtime deploy client (deploy path b — used by the generated-bundle acceptance sp1/security)

**Files:**
- Modify: `src/runtime/server/*` (new `DeployClient`)
- Possibly modify (per fail rule): `pragmatic-platform-admin/src/tenant-plane/tenant-api/tenant-api-endpoint.ts` + `environment-service.ts` to expose a deploy-token mint leaf if none is reachable
- Test: `src/runtime/tests/deploy-client.test.ts`

**Interfaces:**
- Consumes: `environment-service.ts :: AdminIssueDeployToken`; env RPC `ApplicationDeployProtocol.Deploy` with `CypherAppDeployParamsDto` (from `@pragmatic-tech-ai/pragmatic-protocol`); the `sp1-app-builder.ts` / `hello-app-builder.ts` `DeployParams()` output.
- Produces: `DeployClient.Deploy(env, params: CypherAppDeployParamsDto): Promise<void>` driving a real route.

- [ ] Step 1: **Confirm the route first** (fail rule): is `AdminIssueDeployToken` reachable over a tenant-api leaf, or must a `POST admin/deploy-token` leaf be added in the sibling `pragmatic-platform-admin`? Record the finding in the task report. Then write the failing test against a fake transport.
- [ ] Step 2: Run; expect FAIL.
- [ ] Step 3: Implement `DeployClient` (mint deploy token, call the deploy RPC with the bundle params). If a token-mint leaf must be added, add it in the sibling platform-admin tenant-api following the `add(HttpMethod.Post, …, R.Admin, …)` pattern + `environment-service` proxy; else call the existing one.
- [ ] Step 4: Run; expect PASS.
- [ ] Step 5: Commit.

### Task 4: Client-runtime authoring+deploy (deploy path a) + browser proof + sp0 acceptance

This task delivers **deploy path (a)** — the author-via-Plexus loop — so both owner-chosen paths have a real consumer: sp0 authors via Plexus (path a); the generated-bundle acceptance (sp1/security) deploy via the Task 3 API (path b).

**Files:**
- Modify: `src/runtime/client/client-runtime.ts` (two new Plexus legs: an author→publish→deploy leg, and a served-app browser-proof leg) — follow the existing leg / `IPlexusSurface` seam
- Modify: `src/e2e/acceptance/tests/sp0-acceptance.test.ts` (un-skip, implement)
- Test: the acceptance itself is the test.

**Interfaces:**
- Consumes: Task 1 `AppUrl`/`RuntimeWsUrl`, Task 2 account token; the client runtime's `IPlexusSurface`/leg seam; the live-loop served-app sign-in (cookie/browser-login) pattern (the same path the Plexus runtime-live-loop already uses to author+publish). No Task 3 dependency — path (a) deploys through Plexus itself.
- Produces: a client-runtime authoring+deploy leg and a browser-proof leg reusable by other acceptance.

- [ ] Step 1: Add the author→publish→deploy Plexus leg (drive Plexus to author a trivial app and publish/deploy it to the provisioned env) and a served-app browser-proof leg that signs in and reads a live env value from `AppUrl`.
- [ ] Step 2: Un-skip `sp0-acceptance.test.ts`; implement as a `Scenario.Run` body: author+publish+deploy a minimal app via Plexus (path a), then render+assert a live env value via the proof leg. Drop the `SkipReason` constants.
- [ ] Step 3: Run on the hive (`E2E_BACKEND=kind`); expect PASS.
- [ ] Step 4: Commit.

---

## Slice sp1 — generated CRUD app, live roles, RBAC denial

### Task 5: App-data CRUD over the runtime WS

**Files:**
- Modify: `src/runtime/server/*` (new `AppDataClient` on the existing `ws-channel-client.ts`)
- Test: `src/runtime/tests/app-data-client.test.ts`

**Interfaces:**
- Consumes: `ws-channel-client.ts` / `agentic-client.ts`; `RuntimeWsUrl` (Task 1); account token (Task 2).
- Produces: `AppDataClient` create/read/update/delete against a deployed concept, as a given principal.

- [ ] Step 1: **Confirm the data-write route/method first** (fail rule: HTTP vs the WS channel); record it. Failing test against a fake channel.
- [ ] Step 2: Run; expect FAIL.
- [ ] Step 3: Implement CRUD over the confirmed surface, parameterized by principal token (so a reader token can be used for the denial path).
- [ ] Step 4: Run; expect PASS.
- [ ] Step 5: Commit.

### Task 6: sp1 acceptance

**Files:**
- Modify: `src/e2e/acceptance/tests/sp1-acceptance.test.ts` (un-skip, implement)
- Consumes: `sp1-app-builder.ts`, Task 3 deploy, Task 5 CRUD, existing `ILoopEnvironments.AdminSetSecurityModel`/`AdminGrantRole`/`AdminCreateAccount`.

- [ ] Step 1: Un-skip; implement as a `Scenario.Run` body — generate the per-concept CRUD app (`sp1-app-builder`), deploy it, set the per-concept security model + grant the admin role (existing routes), do admin CRUD (Task 5), then assert the reader/ungranted principal is **denied** (fail-closed authorization error). Drop the `SkipReason` constants.
- [ ] Step 2: Run on the hive; expect PASS (admin CRUD succeeds, reader denied).
- [ ] Step 3: Commit.

---

## Slice security — build the one new route, then full-breadth acceptance

### Task 7: NEW connector-credentials route (env-server + sibling platform-admin)

**Files:**
- Modify: `pragmatic-env-server/server/src/host/server-connection-handler.ts` (`RegisterAdminHandlers`: `AdminProtocol.SetConnectorCredentials`), `host/admin-service.ts` (method), `host/policy-gate.ts` (gate entry)
- Modify: `pragmatic-platform-admin/src/tenant-plane/tenant-api/tenant-api-endpoint.ts` (`PUT .../admin/connector-credentials` + path const), `environment-service.ts` (+ `environment-service-contract.ts`) proxy
- Modify: `src/runtime/wire/wire-types.ts` (e2e-owned `ConnectorCredentialsDto` if the protocol does not already export one)
- Test: env-server + platform-admin unit tests mirroring the existing `security-model` route tests

**Interfaces:**
- Consumes: `host/connectors/caller-credential-adapter-factory.ts` (the connector `Config['credentials']` shape) — but the existing `credentials` key is a mode selector, not a secret store. Build a real per-env connector **secret store** (a new `host/connectors/connector-secret-store.ts` or extension of `caller-credentials.ts`) that persists the actual secret and is read by the connector caller-credential path at runtime.
- Produces: env RPC `AdminProtocol.SetConnectorCredentials(env, connectorId, credentials)` backed by the new secret store; tenant-api `PUT /tenant-api/environments/:name/admin/connector-credentials`.

- [ ] Step 1: Failing env-server test — `AdminService.SetConnectorCredentials` persists a connector secret into the new store, the connector caller-credential path reads it back, and the method is gated like the other admin methods.
- [ ] Step 2: Run; expect FAIL.
- [ ] Step 3: Implement the secret store, then the env-server handler + `AdminService` method + policy-gate entry (mirror `AdminSetSecurityModel`), and wire the connector caller-credential path to read from it. Then the platform-admin tenant-api `PUT` leaf + `environment-service` proxy (mirror the `security-model` leaf at `tenant-api-endpoint.ts` L253).
- [ ] Step 4: Run both repos' tests; expect PASS. Build both repos.
- [ ] Step 5: Commit (touches sibling repos; the SDD ledger records the commit in each).

### Task 7b: NEW synced-group injection store (env-server + sibling platform-admin)

The recon found no group store / IdP registrar API (only the local-account registrar). Synced team members/groups beyond `GroupRoleMap` role-mapping need a real store. Build it.

**Files:**
- Create: `pragmatic-env-server/server/src/host/synced-group-store.ts` (persist injected synced groups + their members for an env)
- Modify: `pragmatic-env-server/server/src/host/server-connection-handler.ts` (`AdminProtocol.InjectSyncedGroup` handler), `host/admin-service.ts` (method), `host/policy-gate.ts` (gate), and the identity/claims path that resolves a principal's groups so injected synced groups take effect
- Modify: `pragmatic-platform-admin/src/tenant-plane/tenant-api/tenant-api-endpoint.ts` (`PUT .../admin/synced-groups` leaf + path const), `environment-service.ts` (+ contract) proxy
- Modify: `src/runtime/wire/wire-types.ts` (e2e-owned `SyncedGroupDto` if the protocol lacks one)
- Test: env-server unit test (inject a synced group with members; a principal in it resolves the group; roles mapped to it apply), mirroring the `security-model` route tests

**Interfaces:**
- Produces: env RPC `AdminProtocol.InjectSyncedGroup(env, group, members)` backed by the new store; tenant-api `PUT /tenant-api/environments/:name/admin/synced-groups`; the group resolution path reads injected groups so `SecurityModelDto` role grants to a group apply to its members.

- [ ] Step 1: Failing env-server test — injecting a synced group with members, then resolving a member principal, yields that group; a role granted to the group applies to the member.
- [ ] Step 2: Run; expect FAIL.
- [ ] Step 3: Implement the store, the `AdminProtocol.InjectSyncedGroup` handler + `AdminService` method + policy-gate entry, and wire the principal→groups resolution to include injected synced groups. Then the platform-admin tenant-api `PUT` leaf + `environment-service` proxy.
- [ ] Step 4: Run both repos' tests; expect PASS. Build both repos.
- [ ] Step 5: Commit (touches sibling repos).

### Task 8: Server-runtime wrappers for the existing + new admin reads

**Files:**
- Modify: `src/runtime/server/loop-environments.ts` (`ILoopEnvironments`: add `AdminListSecurityChanges`, `AdminListTeamMembers`, `AdminSetConnectorCredentials`, `AdminInjectSyncedGroup`)
- Test: `src/runtime/tests/loop-environments-admin-reads.test.ts`

**Interfaces:**
- Consumes: existing `GET admin/security-changes`, `GET admin/team-members/:team`; the Task 7 `PUT admin/connector-credentials`; the Task 7b `PUT admin/synced-groups`.
- Produces: the four wrapper methods, following the existing `AdminGetSecurityModel` pattern.

- [ ] Step 1: Failing test (fake transport) for the four wrappers hitting the right paths.
- [ ] Step 2: Run; expect FAIL.
- [ ] Step 3: Implement the wrappers.
- [ ] Step 4: Run; expect PASS.
- [ ] Step 5: Commit.

### Task 9: Upgrade (second-version deploy) + post-upgrade survival read

**Files:**
- Modify: `src/runtime/server/*` (a thin `Upgrade` helper reusing Task 3 `DeployClient` for a second version) — or fold into the acceptance if trivial
- Test: `src/runtime/tests/upgrade-survival.test.ts` (unit, fake transport) if a helper is added

**Interfaces:**
- Consumes: Task 3 deploy (same app, bumped version); existing `AdminGetSecurityModel` (`roleOverrides`) + `AdminListSecurityChanges`.

- [ ] Step 1: Failing test — deploying a second version then reading the security model shows prior role overrides preserved (asserted via the fake transport's recorded state).
- [ ] Step 2: Run; expect FAIL.
- [ ] Step 3: Implement the helper (redeploy bumped version; read overrides + changes).
- [ ] Step 4: Run; expect PASS.
- [ ] Step 5: Commit.

### Task 10: access-control acceptance (full tier-1 breadth)

**Files:**
- Modify: `src/e2e/acceptance/tests/access-control-acceptance.test.ts` (un-skip, implement)

**Interfaces:**
- Consumes: Tasks 1–9 (endpoint, token, both deploy paths, CRUD, connector-creds route, synced-group injection, admin-read wrappers, upgrade), plus existing `AdminSetSecurityModel`/`AdminGrantRole`/`AdminCreateAccount` and `ILoopGraphs.Promote`.

- [ ] Step 1: Un-skip; implement as `Scenario.Run` bodies covering the full tier-1 breadth: business-unit depth + secured fields (security-model), manual team members (security-model `users`/`teams`) and **synced** groups (the new `AdminInjectSyncedGroup`, Task 7b), sharing, hidden edges, connector credentials (Task 7), role overrides surviving an upgrade (Task 9), deploy security-change reports (`AdminListSecurityChanges`), and a dev-environment creator administering it (`ILoopGraphs.Promote` dev→runtime). Drop the `SkipReason` constants. The intent is **full reinstatement with no planned skips** — Tasks 7/7b/9 build the pieces that were missing.
- [ ] Step 2: Only if an assertion hits a capability truly not covered by Tasks 1–9 and not foreseen here, surface it to the controller before skipping — a planned-skip is a plan defect to fix, not an accepted outcome.
- [ ] Step 3: Run on the hive; expect PASS across the tier-1 breadth.
- [ ] Step 4: Commit.

---

## Notes for execution

- Build order matters across repos: **Tasks 7 and 7b (env-server + platform-admin) before** Task 8's wrappers and Task 10's CRM/synced-group steps. The sibling repos must build and their images be reachable on the hive before the e2e client calls the new routes.
- sp0 (Tasks 1–4) and sp1 (Tasks 5–6) are self-contained in pragmatic-e2e and can land and prove value before the cross-repo security slice.
- Verification is the acceptance running on the hive (`E2E_BACKEND=kind`), not just unit tests.
