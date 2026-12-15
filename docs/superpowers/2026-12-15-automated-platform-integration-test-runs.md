# Automated Platform Integration Test Runs — Design Spec

Status: **Draft for review** (2026-12-15)
Owner: Eugene · Author: Claude (project thread "Automated Platform Testing")

This is a clean-slate design. All prior `pragmatic-e2e` run code, branches and logs
were deliberately removed; nothing here revives them. The design is agreed in this
document before any implementation code is written.

---

## 1. Goal

A **controllable** way to run automated integration tests against the **real
Pragmatic platform deployment on hive-laptop** — not a throwaway hive — where every
run has an explicit start/stop/status, a declared and guarded target, a known
isolation scope, and guaranteed cleanup. Runs produce full logs on disk and a
compact structured result that agents (and Eugene) orchestrate on without ever
tailing raw output into a context window.

### 1.1 First journey (v1)

**View graph data in Plexus** — validated at the shared data layer Plexus's graph
view consumes, through the running environment API (see §5).

## 2. Non-goals

- **No provisioning a separate kind hive** through the host agent. That is exactly
  what deadlocked the previous attempt (the host agent had a single slot, held by
  the staff hive, so stack-up timed out). Isolation is achieved *inside* the existing
  hive (§4).
- **No driving console internals.** Tests drive consoles and environments through
  their **running APIs** only.
- **No Electron / Plexus UI automation in this layer.** The existing Plexus
  Playwright harness (`plexus/apps/plexus/e2e`) stays separate and untouched; this
  layer is API/protocol-level platform integration.
- **No tailing of raw test/hive output into an agent context.** A classifier stopped
  the previous agent sessions that did this; a run that reads back only exit codes
  and pass/fail finished fine (§6).

## 3. Principles (carried rules)

1. Proper fixes only — no interim hacks or off-design fallbacks.
2. Tests and heavy work run on **hive-laptop** via
   `D:\architecture-agent\dev-kit\tools\hive-run\bin\hive.cmd run`, never locally.
3. Bare `kubectl` on the hive is the **staff (prod)** hive — any kube access passes
   an explicit `--context`; the e2e layer prefers running APIs over `kubectl`
   entirely and never resolves to the staff context.
4. Shared packages are published properly (GitHub Packages); no local file/dist links.
5. `CI_TOKEN` is the only CI token name. Test-identity bearer tokens are a separate
   secret, held hive-local only (§8).
6. Only **one Remote Control device session** at a time; runs are sequential.

## 4. Target model and isolation

### 4.1 One dedicated e2e tenant

Everything runs under a single **dedicated e2e tenant** on the hive-laptop
deployment. This tenant is the only valid target. The **staff hive/tenant is never a
valid target** and the runner refuses it hard (§4.4).

> **Decided (Eugene, 2026-12-15):** a **dedicated `e2e` tenant** is created on the
> hive deployment; it is the only valid target.

### 4.2 Two isolation modes (per run)

Each run declares its mode; both live under the e2e tenant.

- **`attach`** — run against a **standing e2e environment**, resetting a known
  subgraph to a baseline before and after the run. No per-run approval needed. This
  is the fast, unattended default.
- **`ephemeral`** — **create a fresh environment within the e2e tenant**, run, then
  tear it down. This is a `tenant.environment` operation *inside the existing hive*
  — crucially **not** a new kind hive through the host agent. It may optionally be
  seeded from a **replica base** (§4.5).
  - **Fully autonomous (decided):** environment bring-up/teardown is a supervised
    AutomationGate action *in general*, but the test agent identity runs with its
    **AutomationGate ceiling set to `autonomous` within the e2e tenant** (§8.4), so
    `ephemeral` runs need **no per-run approval** — just like `attach`. Staff/prod
    keeps its `supervised` posture; this autonomy is fenced to the test tenant.

The mode is a first-class run input because different runs legitimately want
different approaches (fast reset vs. pristine-from-scratch). An env pool is an
optional later optimization for *speed*, not for approvals.

### 4.3 Baseline / seed

For `attach`, a run resets a named subgraph to a baseline before it starts and after
it ends (even on failure). The baseline definition is checked in. Seeding/reset is
done through the running env graph API (Cypher writes), never by touching storage
directly.

### 4.4 Staff guard (hard)

- Target **profiles** are checked-in config: each names tenant, environment, and the
  endpoints (graph ws, console API). Secrets are *not* in the profile (§8).
- Before any run, the runner resolves the profile and **refuses** unless the target
  tenant is on an explicit allowlist and is not the staff tenant/context. The guard
  is fail-closed: an unrecognised or unresolved target aborts the run.
- Staff may **never** be a run **target**. It may be a **read-only replica source**
  only, under the separate narrowly-scoped credential described in §4.5.

### 4.5 Replica environments (seed from an existing environment)

An `ephemeral` run may take an optional **replica base** — an existing environment to
clone from, addressed as `<tenant-or-realm>/<environment>`:

```
e2e run plexus-data-connection --mode ephemeral \
    --replica-base pragmatic-001/dev-environment
```

The run provisions a fresh environment in the e2e tenant, replicates the base into
it, runs, then tears it down.

**Replication is pure-API — the source is touched with reads only:**

- **Config / structure:** recreate the base's solutions / projects / models in the
  target over the running API (`SolutionProtocol` + package creation). Nothing
  pre-built clones an environment today; this is new. (Fidelity detail for the plan:
  recreate-via-API vs. copying the base's compiled package artifacts from blob
  storage — pinned in the implementation plan.)
- **Graph data:** page the base's graph with `GraphCypherSource` reads
  (`cypher/query`, `MATCH (n) RETURN n` per model) and **replay** them as
  `CREATE` / `MERGE` into the target via `CypherProtocol.Execute` (`cypher/execute`,
  per `modelId`). This needs a new **write-side Cypher transport** — today's
  `ICypherTransport` wires reads only; the client already exposes `CypherExecute`.
- We deliberately **reject the storage-level LMDB copy**: it needs the source's
  ownership lease and cannot guarantee a zero-write, live source. Pure-API keeps the
  source provably read-only.

**Staff as a read-only base — the one safety decision.** A base's realm id equals its
environment id, so reading `pragmatic-001/dev-environment` is a **cross-realm read
into the staff realm**. This must **not** come bundled with the test agent's
e2e-tenant autonomy. Replica-from-staff uses a **separate, narrowly-scoped,
read-only credential** — an `Inspect`-scoped token for the *source* environment,
provisioned as a deliberate grant. Net effect: staff data can seed a local test
replica, but staff is **never written**, and staff read-access stays a conscious,
minimal, auditable grant rather than a side effect of the agent's autonomy.

## 5. Journey 1 — view graph data (grounded)

The shared, headless read path already exists:
`@pragmatic-tech-ai/pragmatic-graph-connection` (currently v0.44, in
`pragmatic-shared`):

- `NodeCypherTransportFactory.ConnectAsync(url, bearerToken)` (the `./node` entry)
  dials the environment's **WebSocket** with the protocol client and wraps it as an
  `ICypherTransport`.
- `GraphCypherSource` runs Cypher (`MATCH (n) RETURN n` for the whole graph, plus
  roots / adjacency / by-id) and shapes rows into a source-agnostic `GraphData`
  (nodes + their outgoing edges).

This is **the same data source Plexus's graph view consumes**, so the e2e asserts
"graph data is viewable in Plexus" at that layer — through the running env API, with
no Plexus internals and no Electron UI.

**v1 test shape:** connect to the e2e environment's graph ws with a test bearer
token → `LoadGraph(target)` → assert the seeded nodes/edges are present and correctly
shaped; also exercise `LoadRoots` and `LoadAdjacency` against known ids.

> **Note:** `plexus` `main` does not import `graph-connection` yet (the plexus
> slimming program is still pending). Scoping journey 1 against the graph-connection
> layer directly is deliberate — it tests the architecturally-correct shared path and
> is not blocked on that program.

## 6. Runner architecture

A plain Node process — **no agent in the loop while it runs**. Launched on the hive
via `hive.cmd run pragmatic-e2e -- <e2e cli...>`.

### 6.1 Run directory

Each run writes everything to `runs/<run-id>/` (git-ignored):

- `run.log` — full, unabridged output (all test + transport logs).
- `<suite>/<test>.log` — per-test log.
- `result.json` — the compact structured summary (§6.2), the only thing an agent
  reads by default.

### 6.2 `result.json` (compact, agent-facing)

```jsonc
{
  "schema": 1,
  "runId": "20261215-0657-ab12",
  "target": "e2e-dev",          // profile name
  "mode": "attach",             // attach | ephemeral
  "startedAt": "...", "endedAt": "...",
  "status": "passed",           // passed | failed | aborted | error
  "counts": { "total": 3, "passed": 3, "failed": 0, "skipped": 0 },
  "tests": [
    { "name": "graph/load-graph", "status": "passed",
      "durationMs": 1840, "log": "graph/load-graph.log", "failure": null }
  ]
}
```

Agents orchestrate on `status` + `counts` + per-test `status`, and grep the named
logs **on demand**. Raw output never flows back through an agent context.

### 6.3 Control surface

An `e2e` CLI in `pragmatic-e2e`:

- `e2e run <suite> --target <profile> --mode attach|ephemeral` — starts a run,
  prints the run id and the path to `result.json`.
- `e2e status <run-id>` — prints the current `result.json` (or "running").
- `e2e stop <run-id>` — requests a graceful stop; the runner checks a stop sentinel
  between tests, then runs teardown/cleanup and marks the run `aborted`.

Because start/stop/status all operate on the **run directory**, a run launched via
`hive.cmd run` is controllable afterwards by anything with access to that directory.

### 6.4 Cleanup guarantee

Teardown (baseline reset for `attach`; environment destroy for `ephemeral`) runs on
**every** exit path — pass, fail, abort, or crash — so a run never leaves the e2e
tenant dirty or an ephemeral environment orphaned.

## 7. Observability / log sink

- **Grafana + Loki, self-hosted on the hive** is the default sink: lightest
  footprint, kube-native, stays entirely local, and matches `pragmatic-observability`'s
  existing **one-JSON-line-per-event** format (ship lines via Grafana Alloy).
- The platform containers already carry an `otlpEndpoint` concept, so keep the OTLP
  path open to **graduate to SigNoz / Tempo** for trace-level correlation (APM-grade)
  later, without rework.
- The e2e runner points its `run.log` / `result.json` at the **same Loki**, so test
  runs are queryable right next to platform logs.
- Scope (per Eugene): platform runtime logs **and** e2e runs; **local-only**, no
  cloud sink.

## 8. Test identity, impersonation, and secrets

Decided (Eugene, 2026-12-15): a **dedicated test IdP realm** (its own issuer,
separate from the staff realm `pragmatic-001`) backs the e2e tenant. Everything
below lives only in that realm / the e2e tenant.

### 8.1 The test agent identity

A single **agentic identity** = a realm **service account** (no new principal kind
needed): registered as an OIDC client, authenticating `client_credentials` +
`private_key_jwt` (ES256), issued an RFC 9068 `at+jwt` with
`pragmatic_principal: "service"`, `sub = service:<id>`, audited as `agent:<clientId>`.
This mirrors today's `agent:coordinator` and needs no platform change to create.

### 8.2 Act-as / impersonation — **a new, bounded platform capability**

The e2e agent must **act as several test users** to drive multi-user scenarios. The
platform does **not** support this today: there is no internal token-exchange,
`act_as`/actor claim, or "run as user" path. (The only `on_behalf_of` is OAuth2 OBO
to *upstream* IdPs, and it explicitly refuses service principals.) So this is a real,
greenfield addition — built properly, not faked:

- **Issue an act-as token** in the test realm's token issuer (tenant-idp): the agent
  exchanges its service token for a short-lived **user token** for a named test user
  — `sub = user:<testUserId>` carrying an **actor claim** (`act`, RFC 8693 style)
  naming the agent — via a new internal token-exchange endpoint.
- **Enforce service-only and test-only.** The environment server honors an act-as
  token only when the actor is a service principal **and** a new
  **`TokenScope` = `environment-impersonate`** is present, checked in `TokenScopeGate`
  / `ScopedAccessContext`. The staff realm never issues that scope.

This capability spans **pragmatic-shared (pragmatic-identity)** + **tenant-idp** +
**pragmatic-env-server**; it is its own workstream and a prerequisite for any
multi-user journey (§11).

### 8.3 Test users

Impersonated users are a provisioned set in the **source-local** backend of the test
realm (username/password accounts via `LocalAccountRegistrar`), seeded as e2e
fixtures scoped to the test/ephemeral environment's realm. There is no standing
test-user seed today, so the e2e system owns provisioning them.

### 8.4 Full autonomy on test, fenced from staff

Per decision, the test agent runs with **no approvals**: its **AutomationGate ceiling
is `autonomous`** within the e2e tenant (including `ephemeral` env bring-up/teardown),
while staff/prod stays `supervised`. The whole impersonation capability is fenced from
staff by four independent gates: (1) the separate test IdP realm, (2) the
`environment-impersonate` scope the staff realm never issues, (3) service-principal-only
enforcement, (4) the e2e-tenant allowlist / staff guard (§4.4).

### 8.5 Secrets

The agent's signing key / client credential is held **hive-local only** (the
`CI_TOKEN`-style discipline): never in the app, an RPC result, a trace, a session
file, a log, git, or a message. Target profiles reference identities by name, not by
secret.

## 9. Repo, stack, and execution

- Lives in **`pragmatic-e2e`** (TypeScript, matching the platform stack). Tests live
  in `tests/` subfolders per the repo conventions.
- Executed on hive-laptop via `hive.cmd run pragmatic-e2e -- <cmd>`; outputs land
  under the checkout's `runs/` and `D:\hive-out\pragmatic-e2e`.
- Consumes the shared packages (`pragmatic-graph-connection`, etc.) from GitHub
  Packages, not relative source paths.
- Branch from `origin/main`; CI note: hosted CI on `pragmatic-ai-platform` is
  billing-blocked — the hive is the green bar.

## 10. Decisions (resolved 2026-12-15)

1. **Dedicated e2e tenant** — create a dedicated `e2e` tenant. ✅ (§4.1)
2. **Test identity** — a **dedicated test IdP realm** with a dedicated test agent
   identity. ✅ (§8)
3. **Ephemeral autonomy** — **no approvals, full autonomy** via an `autonomous`
   AutomationGate ceiling scoped to the e2e tenant; no env pool required. ✅ (§4.2, §8.4)
4. **Multi-user impersonation** — the test agent can **act as several test users**;
   this is a new, test-only, bounded platform capability (§8.2). ✅ (new requirement)
5. **Replica environments** — an `ephemeral` run can be seeded from an existing
   environment (incl. `pragmatic-001/dev-environment`) via pure-API replication, with
   the source strictly read-only (§4.5). ✅ (new requirement)

6. **Staff-as-read-only-source credential** — confirmed (Eugene, 2026-12-15):
   replica-from-staff reads via a separate, deliberately-provisioned `Inspect`-scoped
   read-only credential for the source environment, kept distinct from the test
   agent's e2e-tenant autonomy; staff is never a target and never written. ✅

All design decisions are resolved. Implementation plan:
`2026-12-15-automated-platform-integration-test-runs-plan.md`.

## 11. Phasing

- **Platform prerequisite (parallel workstream):** the act-as / impersonation
  capability (§8.2) across pragmatic-identity + tenant-idp + env-server, plus the
  dedicated test IdP realm, test agent identity, and seeded test users. Needed before
  any multi-user journey; single-identity journey 1 does not depend on it.
- **v1:** dedicated `e2e` tenant + test realm + single test identity; runner +
  control surface + `result.json`; journey 1 (view graph data) in `attach` mode;
  Loki sink on the hive.
- **v2:** impersonation live → multi-user journeys; `ephemeral` mode (fully
  autonomous); **replica environments** (write-side Cypher transport + config
  replication, §4.5); more journeys (IdP login, solution/project create, env lifecycle).
- **v3:** OTLP traces into SigNoz/Tempo for cross-service correlation.
