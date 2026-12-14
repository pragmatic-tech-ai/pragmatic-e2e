# E2E Two-Runtime Black-Box Harness — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split the e2e harness into a client runtime (real Plexus against a provided environment) and a server runtime (backend HTTP/WS APIs + agentic interface), remove every `pragmatic-tenant-plane` import, and move e2e onto the current package generation.

**Architecture:** Two black-box runtimes, neither importing console internals. The **client runtime** is the existing `src/journey/` subsystem (`PlexusLeg` launches the real Plexus Electron app against a live environment's realm with provided credentials and drives/asserts the UI). The **server runtime** is factored out of `src/live-loop/` — its already-API-driven clients (`OperatorApiClient`, `TenantOwnerSession`, `TenantApiLoopEnvironments`, `StackLoopGraphs`) plus the WS channels and an agentic-interface client — de-coupled from tenant-plane by introducing an e2e-owned wire-types module. The server runtime provisions/seeds an environment and mints credentials; the client runtime consumes them.

**Tech Stack:** TypeScript (OOP, Allman, PascalCase public members, no inline string literals), Node test runner (`tsx --test`), `fetch`/WS for the server runtime, Playwright/Electron under Xvfb for the client runtime, `pragmatic-act` action API for the agentic interface. Builds/tests run on the hive (`hive.cmd run`).

**Spec:** `docs/superpowers/specs/2026-12-13-e2e-api-driven-harness-design.md`

## Global Constraints

- Current generation only: `@pragmatic-tech-ai/todl ^0.67.0`, `pragmatic-graph ^0.7.0`, `todl-runtime ^0.7.2`, shared packages `^0.44.0`. **Zero `pragmatic-tenant-plane` imports** in either runtime or any test, at any version.
- No console-internal code in e2e: never import or re-implement `BundleBuilder`, `K8sManifestBuilder`, `EnvironmentWorkloadFactory`, `PortAllocator`, `ControlPlaneHost`, `TenantConsoleHost`, `ServerBootstrap`, `TenantPlaneComposer`, or the SQL stores. The running console does that work.
- Registry auth via `${NODE_AUTH_TOKEN}`/`${CI_TOKEN}` in `.npmrc`; never a committed literal token.
- Backend under test: pinned published console images started by a lightweight local runtime (not console source, not kind) except `live-loop`'s own hosted-enrolment scenario. Environment provisioned-per-run by default; standing env (`pragmatic-dev`) an opt-in escape hatch.
- Secrets (Owner password, realm tokens) go to private temp files, never env values or logs.
- Each phase leaves its suite green **on the hive**; that run is the verification of record.

## Verification approach

The foundation tasks (1–6) are **unit-tested against fixtures** — request building, response parsing, auth-header handling, selection logic, scenario orchestration with a faked backend — so they need no live cluster and run fast under a fresh implementer. **Live integration** against a real backend is concentrated at two points: the **Task 7 integration checkpoint** (provision + operator-login under `E2E_BACKEND=kind`, and `standing` when creds are supplied) and the **per-suite migrations (8–10)**, which run on the hive. This is also where Task 1's wire fixtures are **re-pinned against a live response** and the `*/status` enums are set from real values.

## Review Focus

- **Residual coupling:** after each phase, `grep -r pragmatic-tenant-plane src` for the touched area must be empty (import lines; a doc-comment mention is not an import). Pin this with a test in Task 8 that asserts the whole `src` tree has no tenant-plane import.
- **Wire-type drift:** a hand-written wire DTO that silently diverges from the console's real response. Pin with a round-trip test (Task 1) that validates each wire type against a captured real response fixture.
- **Credential leakage:** Owner password / realm token appearing in a log line, error message, or env value. Pin with a test (Task 3) asserting the client-runtime launch path writes secrets only to a private temp file and the thin client never includes the password outside the login body.
- **Lost assertion on migration:** a converted test that no longer checks what it used to because its DB-level assertion had no API/UI equivalent and was quietly dropped. Pin with the gap-ledger rule (Task 5): every dropped-from-DB assertion is either re-expressed or recorded with its disposition; a migration task is incomplete while any assertion is silently gone.
- **Mixed-generation install:** the cutover leaving a second package generation resolvable. Pin with a test (Task 8) asserting a single resolved copy of `@pragmatic-tech-ai/pragmatic-app-host` in the tree.

---

## Task 1: E2E-owned wire-types module

**Files:**
- Create: `src/runtime/wire/wire-types.ts`
- Create: `src/runtime/wire/tests/wire-types.test.ts`
- Create: `src/runtime/wire/tests/fixtures/` (captured real responses)

**Interfaces:**
- Produces: the request/response DTOs and enums the server-runtime clients need, replacing the tenant-plane imports they use today — at minimum `EnvType`, `EnvStatus`, `Template`, `PromotionResultDto`, `SecurityModelDto`, `SecurityCatalogDto`, `CreateAccountParams`, `GrantMutationDto`, `TokenIssuedDto`, `ApiAnswer`. Exact set is driven by what Tasks 2 and 5 consume.

- [ ] **Step 1: Write the failing round-trip test.** For each wire type, a test that parses a captured real-response fixture (a JSON body from a live console call) and asserts the type's fields are all present and typed as declared. Name: `test_wire_types_match_captured_responses`.
- [ ] **Step 2: Run it, expect FAIL** (module/fixtures absent).
- [ ] **Step 3: Capture fixtures** from a live backend call (one per type; obtain via the server runtime once Task 2 can call, or a recorded response). Store under `fixtures/`.
- [ ] **Step 4: Declare the wire types** in `wire-types.ts` (plain interfaces/enums mirroring the wire JSON; property casing matches the JSON exactly). No behavior, no imports from any `@pragmatic-tech-ai` package.
- [ ] **Step 5: Run the test, expect PASS.**
- [ ] **Step 6: Commit.**

> Note: fixtures depend on a reachable backend (Task 2). If Task 1 runs first, capture fixtures from a hand-run console call or defer Step 3/5 until Task 2's client exists, then close Task 1. The task reviewer treats Task 1 as complete only with real fixtures validated.

## Task 2: Server runtime — thin client + API drivers, de-coupled

**Files:**
- Create: `src/runtime/server/server-runtime.ts` (the runtime entry: holds the backend base URL/WS endpoint + the clients below)
- Move/adapt: the API clients currently in `src/live-loop/operator-api-client.ts`, `src/live-loop/loop-stack-adapters.ts` (`OperatorApiClient`, `TenantOwnerSession`, `TenantApiLoopEnvironments`, `StackLoopGraphs`, `LoopApiAnswers`) into `src/runtime/server/`
- Create: `src/runtime/server/tests/server-runtime.test.ts`

**Interfaces:**
- Consumes: Task 1 wire types.
- Produces: `ServerRuntime` with `Operator(): IOperatorApi`, `TenantOwner(creds): ILoopApi`, `Environments(): ILoopEnvironments` (`Create`/`Delete`/`AdminCreateAccount`/`AdminGrantRole`/`AdminGet|SetSecurityModel`/`AdminGetSecurityCatalog`), `Graphs(): ILoopGraphs` (`Create`/`Promote`), and the WS channels (admin/desktop-relay/cypher) as thin clients. All return `ApiAnswer`/wire types; none import tenant-plane.

- [ ] **Step 1: Write the failing test** `test_server_runtime_drives_environment_lifecycle_via_api` — against a running backend (Task 7 runtime or a standing env), create an environment, grant a role, read the security model back, delete it; assert each `ApiAnswer` status.
- [ ] **Step 2: Run it, expect FAIL** (module absent).
- [ ] **Step 3: Move the existing clients** into `src/runtime/server/`, replacing every `pragmatic-tenant-plane` import with Task 1 wire types. Drop the product-logic imports (`BundleBuilder`, `K8sManifestBuilder`, `EnvironmentWorkloadFactory`, `PortAllocator`) — those operations are the console's; remove the code paths that called them in-process in favor of the API call that triggers them.
- [ ] **Step 4: Add the WS channel clients** (admin/desktop-relay/cypher) as thin wrappers over the WS endpoint, keyed by action/message name.
- [ ] **Step 5: Run the test, expect PASS** on the hive against a running backend.
- [ ] **Step 6: Commit.**

## Task 3: Server runtime — agentic-interface client

**Files:**
- Create: `src/runtime/server/agentic-client.ts`
- Create: `src/runtime/server/tests/agentic-client.test.ts`

**Interfaces:**
- Consumes: the server runtime's base endpoint + operator/realm auth.
- Produces: `AgenticClient.Invoke(console: string, action: string, params?, body?, approvalId?): Promise<ActionOutcome>` driving the same action surface `pragmatic-act` fronts (`tenant.environment.create`, `platform.operators.*`, `tenant.realm.*`, `platform.releases.refresh`, `seed*`), returning the queued/approved outcome shape (wire type from Task 1).

- [ ] **Step 1: Write the failing test** `test_agentic_client_invokes_action_and_reports_queued_outcome`.
- [ ] **Step 2: Run it, expect FAIL.**
- [ ] **Step 3: Implement `AgenticClient`** over the action HTTP endpoint with operator/realm auth; never put the password anywhere but the login body; secrets to temp files only.
- [ ] **Step 4: Run the test, expect PASS** against the running backend.
- [ ] **Step 5: Commit.**

## Task 4: Client runtime — formalize the journey as the client runtime

**Files:**
- Create: `src/runtime/client/client-runtime.ts` (thin facade over `src/journey/`: launch Plexus against an environment + credentials, drive, assert)
- Modify: `src/journey/legs/plexus-leg.ts` only if it carries any tenant-plane import (it does not today — verify)
- Create: `src/runtime/client/tests/client-runtime.test.ts`

**Interfaces:**
- Produces: the `EnvironmentHandle` type (base URL / console host + realm) and the `Credentials` type (Owner sign-in or realm token) — this task owns their declarations, as the client runtime's input contract. Task 6 returns values of these. Also `ClientRuntime.LaunchAgainst(env: EnvironmentHandle, creds: Credentials): Promise<PlexusSession>` with `OpenSolution(name)`, `OpenGraph()`, and read-back assertions, wrapping the existing `PlexusLeg`/journey drivers. No tenant-plane import.

- [ ] **Step 1: Write the failing test** `test_client_runtime_signs_in_and_reads_environment` — launch Plexus against a provided env+creds, assert sign-in reaches the tenant realm and the environment is selectable.
- [ ] **Step 2: Run it, expect FAIL.**
- [ ] **Step 3: Implement the facade** over `journey` + `live-loop-realm-sign-in`; take env+creds as parameters (no in-process provisioning here).
- [ ] **Step 4: Run the test, expect PASS** on the hive (Xvfb path).
- [ ] **Step 5: Commit.**

## Task 5: Gap ledger + DB-assertion policy

**Files:**
- Create: `docs/superpowers/records/2026-12-13-e2e-two-runtime/gap-ledger.md`
- Create: `src/runtime/server/inspection-client.ts` (only if/when an inspection endpoint is approved)

- [ ] **Step 1: Inventory** every test that asserts backend state via direct DB access (today `KubectlLoopDatabase.Exec` and the in-process SQL stores). List each in the gap ledger with its assertion.
- [ ] **Step 2: Classify** each: (a) re-expressible via an API/agentic read, (b) movable to a client-runtime UI assertion, or (c) needs a test-only inspection endpoint (owner-approved). `KubectlLoopDatabase` is e2e-owned (kubectl, not tenant-plane) and may remain as a server-runtime infra probe where that is the honest check.
- [ ] **Step 3:** No code to test here; this is the gating artifact the migration tasks consume. A migration task is incomplete while any of its assertions is silently dropped (Review Focus pins this).
- [ ] **Step 4: Commit the ledger.**

## Task 6: Compose — provision → hand off → drive → teardown

**Files:**
- Create: `src/runtime/scenario.ts` (`Scenario.Run`: server runtime provisions+seeds an environment and mints credentials; yields an `EnvironmentHandle`+`Credentials`; client runtime drives; server runtime tears down)
- Create: `src/runtime/tests/scenario.test.ts`

**Interfaces:**
- Consumes: `ServerRuntime` (Tasks 2–3), `ClientRuntime` (Task 4) and its `EnvironmentHandle`/`Credentials` types.
- Produces: `Scenario.Run(spec, body)`, which provisions+seeds via the server runtime and returns a populated `EnvironmentHandle`+`Credentials` for the client runtime.

- [ ] **Step 1: Write the failing test** `test_scenario_provisions_then_plexus_reads_it` — full compose: provision+seed via server runtime, launch Plexus via client runtime, assert the seeded solution is visible, tear down.
- [ ] **Step 2: Run it, expect FAIL.**
- [ ] **Step 3: Implement `Scenario`**, reusing how `PlexusLeg`/live-loop already hand a hosted environment to Plexus.
- [ ] **Step 4: Run the test, expect PASS** on the hive.
- [ ] **Step 5: Commit.**

## Task 7: Backend provider seam — kind-stack and standing-hive (selectable)

> **Decision (2026-12-13):** the console self-applies into a kube cluster, so a "published image + Postgres, no kind" backend cannot serve environment creation. The backend is a **selectable seam** with two implementations, chosen at run time (`E2E_BACKEND=kind|standing`). The server-runtime code is identical for both.

**Files:**
- Create: `src/runtime/backend/backend-provider.ts` (`IBackendProvider.Provision(): Promise<{ handle: EnvironmentHandle; creds: Credentials }>`, `Teardown()`)
- Create: `src/runtime/backend/kind-stack-backend.ts` (generalize `live-loop`'s kind/helm stack; pulls pinned published images into the cluster)
- Create: `src/runtime/backend/standing-hive-backend.ts` (point at an existing hive, e.g. `pragmatic-dev`, with creds from a secret file — never in code/logs)
- Create: `src/runtime/backend/backend-select.ts` (`SelectBackend(env): IBackendProvider` keyed by `E2E_BACKEND`, default `kind`)
- Create: `src/runtime/backend/tests/backend-select.test.ts`

**Interfaces:**
- Produces: `IBackendProvider` yielding an `EnvironmentHandle` + `Credentials` (Task 4 types) that the server and client runtimes drive, identically for both backends. `kind` reuses `live-loop`'s stack; `standing` reads a secret-file credential.

- [ ] **Step 1: Write the failing unit test** `test_backend_select_returns_kind_by_default_and_standing_when_set` (selection logic only — no bring-up).
- [ ] **Step 2: Run it, expect FAIL.**
- [ ] **Step 3: Implement the seam + both providers.** `kind-stack-backend` delegates to the existing live-loop stack bring-up/teardown; `standing-hive-backend` resolves base URL + reads creds from the secret file.
- [ ] **Step 4: Run the selection unit test, expect PASS.** Then the **integration checkpoint** (see Verification note): run one end-to-end provision+operator-login on the hive under `E2E_BACKEND=kind`, and (if creds are provided) under `E2E_BACKEND=standing`.
- [ ] **Step 5: Commit.**

## Task 8: Migrate `e2e/consoles` to the server runtime

**Files:**
- Modify: every file under `src/e2e/consoles/` that constructs `ControlPlaneHost`/`TenantConsoleHost`/SQL stores or imports tenant-plane
- Create: `src/runtime/tests/no-tenant-plane-import.test.ts`, `src/runtime/tests/single-app-host-copy.test.ts`

- [ ] **Step 1: Write the failing guard tests** — `test_src_has_no_tenant_plane_import` (grep the tree) and `test_single_app_host_copy` (one resolved `pragmatic-app-host`). Expect FAIL now.
- [ ] **Step 2:** For each consoles test, replace in-process host construction with the server runtime (Tasks 2–3), resolving its DB assertions per the Task 5 ledger.
- [ ] **Step 3:** Run the consoles suite on the hive, expect PASS; guard tests still fail until cutover (Task 10).
- [ ] **Step 4: Commit.**

## Task 9: Migrate `smoke` to the server runtime (UI assertions to the client runtime)

**Files:**
- Modify: the ~15 files under `src/smoke/`

- [ ] **Step 1:** Convert each smoke file off in-process hosts onto the server runtime; move any user-visible assertion to the client runtime (Task 4) via a `Scenario` (Task 6).
- [ ] **Step 2:** Resolve DB assertions per the Task 5 ledger.
- [ ] **Step 3:** Run the smoke suite on the hive, expect PASS.
- [ ] **Step 4: Commit.**

## Task 10: Migrate `acceptance` + cut over to the current generation

**Files:**
- Modify: `src/e2e/acceptance/sp1-app-builder.ts` (`'architecture'` → `'application'`), `src/e2e/acceptance/fixtures/hello-app/project.plexus` (`"architecture"` → `"application"`), the acceptance tests
- Modify: `package.json` (deps → current generation), `.npmrc` (drop `legacy-peer-deps`), `package-lock.json`
- Modify/clean: `src/live-loop/` — remove the product-logic imports (`BundleBuilder`, `K8sManifestBuilder`, `EnvironmentWorkloadFactory`, `PortAllocator`), driving those via the console instead

- [ ] **Step 1:** Convert the acceptance to the client runtime (Plexus authors + asserts) with the server runtime provisioning/seeding via `Scenario`.
- [ ] **Step 2:** Apply the `architecture`→`application` literal fixes.
- [ ] **Step 3:** Clean `live-loop` of its tenant-plane product-logic imports.
- [ ] **Step 4:** Bump `package.json` to the current generation, delete every remaining `pragmatic-tenant-plane` dependency, remove the `legacy-peer-deps` tolerance from `.npmrc`, reinstall with `${CI_TOKEN}`.
- [ ] **Step 5:** Run the **full** e2e suite on the hive; the Task 8 guard tests (`no-tenant-plane-import`, `single-app-host-copy`) now pass. Expect all green.
- [ ] **Step 6: Commit.**
