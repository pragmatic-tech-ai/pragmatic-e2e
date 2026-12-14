# E2E Black-Box Harness — Two Test Runtimes — Design

**Status:** Draft for approval
**Date:** 2026-12-13
**Owner:** Eugene (`napryaglo`)
**Repo:** `pragmatic-e2e`

## Intent & why

The e2e harness today consumes the consoles **as code**: it imports ~90 symbols from
`@pragmatic-tech-ai/pragmatic-tenant-plane` and constructs the control plane and tenant
console *in-process* (`new ControlPlaneHost({...})`, `TenantConsoleHost`, `ServerBootstrap`,
`TenantPlaneComposer`, the SQL stores, …). That coupling is now actively harmful:

- **It blocks modernization.** `pragmatic-tenant-plane` was deliberately **retired** (its 178
  source files were removed from `pragmatic-shared` in the C5.3 fold-back into
  `pragmatic-tenant-admin`). Only the published `0.29.0` remains, pinned to the old
  `todl ^0.66.5` generation. e2e is its last consumer, so e2e cannot move onto the current
  (`todl 0.67.0` / shared `0.44.0`) generation: mixing the two produces duplicate
  `app-host`/`platform-link` copies whose branded types are mutually incompatible (proven: a
  trial bump yielded 12 such `tsc` errors, and the same clash is an `instanceof` trap at runtime).
- **It tests the wrong thing.** Driving in-process objects exercises internal wiring, not the
  product surface users and agents actually hit.

## The decision: split the harness into two black-box runtimes

Instead of one harness that boots and drives the platform, e2e is split by **the surface under
test**. Neither runtime imports any console internals, so the generation clash disappears by
construction, and together they cover the whole product:

1. **Client test runtime** — launches the **real Plexus app** pointed at a specific
   environment, provided with credentials to access it, and drives it (sign-in, open solution,
   graph, authoring) as a user would. This is the client/desktop surface. It is the
   generalization of the Playwright-driven-Plexus probes already used in this project to
   diagnose the graph against `pragmatic-dev`.

2. **Server test runtime** — drives the **backend** through its own interfaces: the consoles'
   HTTP/WS **APIs** and the **agentic interface** (`pragmatic-act` actions:
   `tenant.environment.create`, `platform.operators.*`, `tenant.realm.*`, `seed*`,
   `platform.releases.refresh`, …). This is the backend/admin/platform surface.

**Why this gives 100% coverage without clashing:** every product path is reached from the
outside — the client runtime covers everything a Plexus user touches; the server runtime covers
everything an operator/admin/agent touches. Nothing is exercised by importing console classes,
so e2e holds no `pragmatic-tenant-plane` and no console-internal code, and therefore no second
package generation.

## How the two runtimes compose

The server runtime is also the **setup plane** for the client runtime:

- The server runtime can **provision and seed an environment** via the API/agentic interface
  (create the environment, seed its solutions/users, grant realm access) and **emit the
  credentials** (a tenant realm token / a `plexus` public-client sign-in) for it.
- The client runtime **consumes an environment + credentials** — either the one the server
  runtime just provisioned, or one supplied externally (e.g. a standing `pragmatic-dev`) — and
  launches Plexus against it.

So a full scenario reads: *server runtime provisions + seeds an environment and mints creds →
client runtime points Plexus at it and asserts the user-visible result → server runtime tears
it down.* Each runtime is also usable alone (server-only API/agentic tests; client-only against
a standing environment).

## Goals

- Two runtimes as above; **zero imports from `pragmatic-tenant-plane`** (and none from the
  private `pragmatic-tenant-admin`) in either.
- The **client runtime** launches the real built Plexus app, signs in with provided
  credentials, targets a named environment, and drives/asserts the UI (Playwright/Electron, the
  in-session probe pattern generalized).
- The **server runtime** drives only published HTTP/WS APIs and the agentic interface, through
  an **e2e-owned thin client** plus the `pragmatic-act` tools.
- e2e tracks the current generation (`todl 0.67.0`, shared `0.44.0`) and stays there.

## Non-goals

- Not un-retiring `pragmatic-tenant-plane`; not publishing a shared client library (either
  re-introduces the coupling we are shedding).
- Not booting or building the platform **from console source** inside e2e, and not constructing
  consoles in-process. The runtimes target a **running** backend (a real environment the server
  runtime provisions via API, or a standing one).
- Not changing any console's product behavior or API. A genuine API/observability gap is
  surfaced here; filling it is a separate owner-approved console-repo change.
- Not rewriting test *intent*. Each migrated test asserts the same behavior; only the surface it
  drives changes (to Plexus, or to the API/agentic interface).

## Anti-goals (what would make this a failure even if it "works")

- Either runtime retaining a `pragmatic-tenant-plane` import or any console-internal code.
- A "thin client" or a client-runtime helper that re-implements console logic
  (`BundleBuilder`/`K8sManifestBuilder`/`EnvironmentWorkloadFactory` — now console-internal —
  must stay in the running console; e2e never builds manifests/workloads/bundles itself).
- A test silently losing coverage because its assertion relied on direct DB/state access with no
  API/agentic or UI-observable equivalent (those are surfaced as gaps, not dropped).

## Constraints (global)

- Current generation only: `todl ^0.67.0`, `@pragmatic-tech-ai/pragmatic-graph ^0.7.0`,
  `todl-runtime ^0.7.2`, shared `^0.44.0`. No `pragmatic-tenant-plane` at any version.
- Registry auth via `${NODE_AUTH_TOKEN}` / `${CI_TOKEN}` (repo `.npmrc`), never a committed
  literal token.
- OOP + Allman + PascalCase public members + no inline string literals, per workspace CLAUDE.md.
- Heavy builds/test runs execute on the hive (`hive.cmd run`), not the dev laptop.
- True verification is the e2e suite itself, run on the hive.

## Grounding (resolved)

- **Transport & auth.** Operations are string-keyed **HTTP actions** (`tenant.environment.create`,
  `tenant.realm.issue-token`, `seed*`, `platform.operators.*`, `platform.releases.refresh`) on
  the tenant-API and operator endpoints. Platform/operator auth is the `cp_session` (as the
  existing `OperatorApiClient.Login` does); tenant auth is a **realm access token** bearer or a
  stored session (the `DesktopAuthGate` path Plexus itself uses). The agentic interface
  (`pragmatic-act`) fronts the same actions with approval gating.
- **Console product logic is already internal.** `BundleBuilder`, `K8sManifestBuilder`,
  `EnvironmentWorkloadFactory`, `PortAllocator` now live in `pragmatic-tenant-admin/src/tenant-plane/`
  (and platform-admin). The running console does this work; e2e drops these imports entirely.
- **A reference already exists for each runtime.** Server: `src/live-loop/operator-api-client.ts`
  (`OperatorApiClient` — e2e-owned HTTP client) + the `pragmatic-act` tools. Client: the
  Playwright/Electron Plexus probes from this session.

## Current suites → runtime

| Today | Runtime |
|---|---|
| `live-loop` (boots real platform via API, but also imports `BundleBuilder`/`K8sManifestBuilder`/`EnvironmentWorkloadFactory` + heavy kind/helm from source) | **Server runtime** for its API drives; its product-logic imports are **dropped** (console does that work). Its kind/helm bring-up is reconsidered under "Open decisions". |
| `e2e/consoles` (owner resets, oidc clients, provisioning, desktop relay — in-process `ControlPlaneHost`/`TenantConsoleHost` + SQL stores) | **Server runtime** via API/agentic; DB-level assertions re-expressed or flagged (gaps) |
| `smoke` (~15 files, in-process hosts) | **Server runtime** via API/agentic; any user-visible assertion that belongs to the UI → **client runtime** |
| `e2e/acceptance` (`sp1-app-builder` — authoring a solution end-to-end) | **Client runtime** (Plexus authors + the UI result) with **server runtime** provisioning/seeding the environment; `'architecture'`→`'application'` literal fixes ride along on the current generation |

## Open decisions (need owner sign-off)

1. **Where the environment comes from for a full run.** Default: the **server runtime provisions
   a throwaway environment via the API/agentic interface** and hands its creds to the client
   runtime (self-contained, reproducible). Alternative/escape hatch: run against a **standing
   environment** (e.g. `pragmatic-dev`) when provisioning is too heavy for a given test.
   **Recommend: provision-per-run by default, standing-env as an opt-in for expensive cases.**
2. **What backend the server runtime drives. (DECIDED 2026-12-13: both, selectable.)** The
   console is *not* a standalone service — it self-applies into a kube cluster
   (`console-self-apply`, `kube-configuration-applier`) and reaches environments in-cluster, so a
   "published image + Postgres, no kind" backend cannot serve `tenant.environment.create`. The
   backend is therefore a **selectable seam** with two implementations, chosen at run time
   (e.g. `E2E_BACKEND=kind|standing`):
   - **`kind` — local kind/helm stack** (generalize `live-loop`'s existing stack; real,
     reproducible, self-contained; pulls pinned published images into the cluster).
     Eugene's recommended default for self-contained runs.
     - **`standing` — an existing hive** (e.g. `pragmatic-dev`) reached with credentials supplied
     via the standard secret-file mechanism (never pasted into code or chat). For fast runs
     against a live environment.
   The server-runtime *code* is identical for both; only the `EnvironmentHandle`/credentials it is
   handed differ.
3. **Test-only inspection endpoints.** Where a server-runtime assertion needs backend state that
   no API/agentic read exposes, may the plan **add a minimal, test-only inspection endpoint** to
   the console (owner-approved console-repo change) rather than drop the assertion?
   **Recommend: yes, minimal.**

## Migration order (phased; each phase leaves its suite green on the hive)

1. **Foundation.** Factor the two runtimes out as first-class e2e harness modules: (a) the
   **server runtime** — promote `OperatorApiClient` into the thin client, add the WS channels
   (admin/desktop-relay/cypher) and the `pragmatic-act` wiring, plus an e2e-owned wire-types
   module (hand-written, round-trip-pinned); (b) the **client runtime** — generalize the
   Plexus/Electron probe into a launch-sign-in-drive-assert harness that takes an
   environment + credentials. Clean `live-loop` of its tenant-plane product-logic imports.
2. **`e2e/consoles` → server runtime.** Convert the console tests; resolve their DB-assertion
   gaps here (most live here).
3. **`smoke` → server runtime** (+ move any UI-shaped assertion to the client runtime).
4. **`acceptance` → client runtime** (server runtime provisions/seeds); apply the literal fixes.
5. **Cutover.** Bump e2e to the current generation, delete every `pragmatic-tenant-plane`
   import, drop the `legacy-peer-deps` tolerance, reinstall, run the full suite on the hive.

Phases 2–4 are independent and can run in any order after phase 1; phase 5 is last.

## What's left to the builder

- Module boundaries/names for the two runtimes (follow existing `live-loop` + probe naming).
- The per-test choice for each DB-assertion gap (re-express via API/agentic, move to the client
  runtime as a UI assertion, or flag for an inspection endpoint), recorded as the plan is written.
- The precise wire-type set and the client runtime's Plexus-driving selectors, driven by the
  actions/screens each converted test actually uses.
