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

> **Pending confirmation (Eugene):** may I designate/create a dedicated `e2e` tenant
> on the hive deployment, or is there an existing tenant you want used? Creating it
> is a change on the real deployment, so I will get your explicit go before executing
> — this spec assumes a dedicated tenant named `e2e`.

### 4.2 Two isolation modes (per run)

Each run declares its mode; both live under the e2e tenant.

- **`attach`** — run against a **standing e2e environment**, resetting a known
  subgraph to a baseline before and after the run. No per-run approval needed. This
  is the fast, unattended default.
- **`ephemeral`** — **create a fresh environment within the e2e tenant**, run, then
  tear it down. This is a `tenant.environment` operation *inside the existing hive*
  — crucially **not** a new kind hive through the host agent.
  - **Known trade-off:** environment bring-up is a **supervised action**
    (approval per run via AutomationGate / `pragmatic-act`), so ephemeral runs are
    **not unattended** unless we pre-provision a small pool of reusable environments.
    `attach` stays fully unattended.

The mode is a first-class run input because different runs legitimately want
different approaches (fast reset vs. pristine-from-scratch).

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

## 8. Auth and secrets

The headless test authenticates to the env graph ws with a **bearer token** for a
**dedicated test identity** (a test IdP identity / service identity scoped to the
e2e tenant only — not a human or staff identity).

- The token is held **hive-local only** (a file/env var on hive-laptop, in the
  `CI_TOKEN`-style discipline): it must never reach the app, an RPC result, a trace,
  a session file, a log, git, or a message. Target profiles reference it by name, not
  value.

> **Pending confirmation (Eugene):** dedicated test IdP identity for this (my
> recommendation), or reuse an existing identity/token you already have?

## 9. Repo, stack, and execution

- Lives in **`pragmatic-e2e`** (TypeScript, matching the platform stack). Tests live
  in `tests/` subfolders per the repo conventions.
- Executed on hive-laptop via `hive.cmd run pragmatic-e2e -- <cmd>`; outputs land
  under the checkout's `runs/` and `D:\hive-out\pragmatic-e2e`.
- Consumes the shared packages (`pragmatic-graph-connection`, etc.) from GitHub
  Packages, not relative source paths.
- Branch from `origin/main`; CI note: hosted CI on `pragmatic-ai-platform` is
  billing-blocked — the hive is the green bar.

## 10. Open decisions (need Eugene)

1. **Dedicated e2e tenant** — create `e2e`, or use an existing tenant? (§4.1)
2. **Test identity / token** — dedicated test IdP identity, or reuse existing? (§8)
3. **Ephemeral pool** — accept per-run supervised approval for `ephemeral`, or
   pre-provision a small reusable environment pool so it's unattended too? (§4.2)

## 11. Phasing

- **v1:** runner + control surface + `result.json`; journey 1 (view graph data) in
  `attach` mode; Loki sink on the hive.
- **v2:** `ephemeral` mode (+ optional env pool); more journeys (IdP login, solution/
  project create, env lifecycle).
- **v3:** OTLP traces into SigNoz/Tempo for cross-service correlation.
