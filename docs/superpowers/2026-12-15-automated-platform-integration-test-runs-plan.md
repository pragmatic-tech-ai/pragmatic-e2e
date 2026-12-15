# Implementation Plan — Automated Platform Integration Test Runs

Status: **Draft for review** (2026-12-15)
Companion to the spec: `2026-12-15-automated-platform-integration-test-runs.md`.
All design decisions in that spec are agreed; this plan turns them into independently
dispatchable tasks.

## How to use this plan

- Each task is sized for **one fresh session** (per the project's lane rule) and
  states its **repos/interfaces**, **done-when**, and **dependencies**. A dispatch
  briefs one task plus the interfaces it touches — not the whole plan.
- **Builds/tests run on hive-laptop** via `hive.cmd run`; bare `kubectl` there is the
  staff hive, so always pass `--context`.
- Shared packages are **published properly** (GitHub Packages), version-bumped; no
  local file/dist links. `CI_TOKEN` is the only CI token name.
- Branch from `origin/main`; keep the e2e work on the project thread branch.

## Workstreams

- **A — Platform: test realm, identity, impersonation, autonomy** (prerequisite for
  multi-user journeys)
- **B — Platform: replica environments**
- **C — e2e runner + control surface** (in `pragmatic-e2e`)
- **D — Observability: Loki on the hive**
- **E — Journeys** (the actual tests)

## Sequencing

```
v1 (first green):  A1 ─ A5a ─ C1 ─ C2 ─ C3a ─ C4 ─ C5 ─ E1   + D1 ─ D2
v2:                A2 ─ A3 ─ A4 ─ A6  (impersonation+autonomy)
                   B1 ─ B2 ─ B3 ─ B4 ─ B5  (replica)
                   C3b (ephemeral+replica wiring) ─ E2 (multi-user, IdP, lifecycle)
v3:                D3 (OTLP traces → SigNoz/Tempo)
```

v1 delivers journey 1 (view graph data, `attach`, single identity) with the runner,
staff guard and Loki — and depends on **none** of the impersonation or replica work.

---

## A — Test realm, identity, impersonation, autonomy

Repos: `pragmatic-tenant-idp`, `pragmatic-shared/packages/pragmatic-identity`,
`pragmatic-shared/packages/pragmatic-identity-source-local`,
`pragmatic-shared/packages/pragmatic-app-host`, `pragmatic-env-server`.

### A1 — Dedicated test IdP realm + test agent service account  _(v1)_
- Stand up a dedicated test realm (own issuer, separate from staff `pragmatic-001`)
  backing the e2e tenant. Register the e2e **agent** as a realm service account (OIDC
  client, `client_credentials` + `private_key_jwt` ES256); confirm the issued
  `at+jwt` carries `pragmatic_principal: service`, `sub = service:<id>`, audited
  `agent:<clientId>`.
- Interfaces: `tenant-idp` realm config + `idp-realm.ts`; `access-token-issuer.ts`
  `IssueService()`. No new principal kind.
- Done-when: the agent can obtain a service token from the test realm and call a
  read-scoped env API; signing key held hive-local only.
- Deps: none (needs the dedicated e2e tenant provisioned — a config step, see C2).

### A5a — Seed a minimal test-user set in source-local  _(v1-lite: 1 user)_
- Provision test users in the test realm's `source-local` backend via
  `LocalAccountRegistrar.Register(...)` (argon2). v1 needs one; A5b adds the full
  fixture set for multi-user.
- Interfaces: `pragmatic-identity-source-local/.../local-account-registrar.ts`; the
  admin `local-accounts` endpoint.
- Done-when: a known test user authenticates against the test realm.
- Deps: A1.

### A2 — `environment-impersonate` TokenScope  _(v2)_
- Add `Impersonate = 'environment-impersonate'` to `TokenScope` and enforce it in
  `TokenScopeGate` / the env-server `ScopedAccessContext`. The staff realm must never
  issue this scope.
- Interfaces: `pragmatic-identity/src/scope/token-scope.ts`, `TokenScopeGate`;
  `pragmatic-env-server` scoped access.
- Done-when: a token without the scope is refused the act-as path; a staff-realm
  token can never carry it.
- Deps: none (can land early).

### A3 — Internal token-exchange (act-as) in the test realm IdP  _(v2)_
- New internal endpoint: the agent exchanges its **service** token for a short-lived
  **user** token for a named test user — `sub = user:<testUserId>` + an `act` actor
  claim (RFC 8693 style) naming the agent. Service-actor-only; test-realm-only.
- Interfaces: `tenant-idp` token endpoint; `access-token-issuer.ts` (new actor-claim
  issuance path).
- Done-when: agent obtains a user token with an `act` claim for a seeded test user;
  a non-service caller is refused.
- Deps: A1, A2, A5a.

### A4 — env-server honors act-as  _(v2)_
- The env-server accepts an act-as token only when actor = service **and** the
  `environment-impersonate` scope is present; the request then runs as the
  impersonated user.
- Interfaces: `pragmatic-env-server` policy-gate / `ScopedAccessContext`.
- Done-when: an act-as call performs an action attributed to the test user; without
  scope/service-actor it is refused.
- Deps: A2, A3.

### A5b — Full test-user fixture set  _(v2)_
- Provision the standing multi-user fixture set (deterministic ids) the multi-user
  journeys need. Deps: A1, A5a.

### A6 — Autonomous AutomationGate ceiling for the test agent  _(v2)_
- Set the test agent's AutomationGate ceiling to `autonomous` **scoped to the e2e
  tenant** (incl. env bring-up/teardown), leaving staff `supervised`.
- Interfaces: `pragmatic-app-host/src/automation/automation-policy.ts`
  (`EffectiveLevel`, per-principal settings), `automation-ceiling.ts`.
- Done-when: an `ephemeral` env lifecycle op by the test agent in the e2e tenant runs
  with no approval; the same op in staff still requires approval.
- Deps: A1.

---

## B — Replica environments

Repos: `pragmatic-shared/packages/pragmatic-graph-connection`, `pragmatic-protocol`,
`pragmatic-env-server`, `pragmatic-e2e`.

### B1 — Write-side Cypher transport  _(v2)_
- Add a write capability to the connection layer: a transport (or an extension of
  `ICypherTransport`) that calls `client.CypherExecute(cypher, params, modelId, ...)`.
  Today's `PragmaticClientCypherTransport` wires `CypherQuery` (reads) only.
- Interfaces: `graph-connection/src/transport/*`, `pragmatic-protocol`
  `CypherProtocol.Execute` / `client.CypherExecute`.
- Done-when: a test writes `CREATE`/`MERGE` into a target env over the API (per
  `modelId`) and reads them back.
- Deps: none.

### B2 — Graph replicator (read source → replay into target)  _(v2)_
- Page the source graph per model with `GraphCypherSource` reads and replay as
  `CREATE`/`MERGE` into the target via B1. Source is touched with **reads only**.
- Done-when: a target env's graph matches the source's for a known model.
- Deps: B1.

### B3 — Config replicator (solutions/models)  _(v2)_
- Recreate the base's solutions/projects/models in the target over the API
  (`SolutionProtocol.CreateSolution` + package creation). **Decide here:**
  recreate-via-API vs. copy the base's compiled package artifacts from blob storage —
  whichever reproduces matching `modelId`s. Document the choice.
- Interfaces: env-server `SolutionProtocol`; per-env `packages/`/`applications/` roots.
- Done-when: the target env has the base's model structure so B2's data is valid.
- Deps: B5 (target must exist).

### B4 — Read-only source credential (incl. staff)  _(v2)_
- Provision a **separate, narrowly-scoped `Inspect`-only** credential for a source
  environment, used for replica-base reads — distinct from the test agent's e2e-tenant
  autonomy. Must allow a cross-realm read of `pragmatic-001/<env>` with **read only**.
- Done-when: replica reads succeed with an `Inspect`-only token; that token cannot
  write anywhere.
- Deps: A2 (scope machinery), A1.

### B5 — Ephemeral env provisioning + teardown  _(v2)_
- Provision/destroy a fresh environment inside the e2e tenant
  (`EnvironmentProvisioning` entry + bring-up + destroy), driven by the test agent
  under the autonomous ceiling.
- Interfaces: `env-server` `EnvironmentRegistry` / provisioning; `?environment=`
  addressing via env-gateway.
- Done-when: the runner creates and tears down an e2e-tenant env with no approval.
- Deps: A6.

---

## C — e2e runner + control surface  (in `pragmatic-e2e`, TypeScript)

### C1 — Runner skeleton: run dir + result.json + logging  _(v1)_
- `e2e` CLI entry; a run writes `runs/<run-id>/` with `run.log`, per-test logs, and
  the compact `result.json` (schema in spec §6.2). `runs/` git-ignored.
- Done-when: a trivial suite produces a valid `result.json` + full logs on disk.
- Deps: none.

### C2 — Target profiles + staff guard  _(v1)_
- Checked-in target profiles (tenant, environment, endpoints — no secrets). Fail-closed
  guard: refuse any target not on the allowlist or resolving to staff; staff allowed
  only as a read-only replica **source** (B4), never a target.
- Done-when: an unknown/staff target aborts before any action; secrets resolved by
  name from hive-local.
- Deps: C1.

### C3a — `attach` mode  _(v1)_ / **C3b — `ephemeral` + `--replica-base`**  _(v2)_
- C3a: run against a standing e2e env, reset a known subgraph to baseline before/after.
- C3b: create a fresh env (B5), optionally seed from a replica base (B2+B3), tear down.
- Done-when (C3a): a run leaves the e2e env at baseline on every exit path.
- Deps: C3a → C2; C3b → B2, B3, B5.

### C4 — Suite/test harness + control (status/stop)  _(v1)_
- Test registration, per-test isolation, `e2e status <run-id>` and
  `e2e stop <run-id>` (graceful stop sentinel checked between tests → teardown).
- Deps: C1.

### C5 — Cleanup on every exit path  _(v1)_
- Teardown (baseline reset / env destroy) runs on pass, fail, abort, crash.
- Deps: C3a (+ C3b when present).

---

## D — Observability: Loki on the hive

### D1 — Grafana + Loki + Alloy on the hive  _(v1)_
- Deploy Grafana + Loki self-hosted on the hive (kube, `--context` the hive dev
  context, never staff); Alloy ships the JSON-line logs. Local-only, no cloud sink.
- Done-when: a hand-written JSON log line is queryable in Grafana.

### D2 — Point platform + e2e runner at Loki  _(v1)_
- Ship `pragmatic-observability` JSON lines and the e2e runner's `run.log` /
  `result.json` to the same Loki. Keep the `otlpEndpoint` path open (no OTLP backend
  yet).
- Deps: D1, C1.

### D3 — OTLP traces → SigNoz/Tempo  _(v3)_
- Add a trace backend and wire the `otlpEndpoint` for cross-service correlation.

---

## E — Journeys

### E1 — Journey 1: view graph data (v1 deliverable)  _(v1)_
- Headless test: connect to the e2e env's graph ws with the single test identity
  (A1), `GraphCypherSource.LoadGraph` / `LoadRoots` / `LoadAdjacency`, assert the
  seeded nodes/edges — the same path Plexus's graph view uses.
- Done-when: green in `attach` mode, logs + `result.json` in Loki.
- Deps: A1, A5a, C1–C5, D2.

### E2 — Multi-user + lifecycle journeys  _(v2)_
- "Plexus data connection" against a replica base; IdP login; solution/project create;
  env lifecycle — using impersonation (A3/A4) and replica (B).
- Deps: A2–A6, B1–B5, C3b.

---

## Open implementation details (decide within the owning task)

- **B3 config fidelity:** recreate-via-API vs. copy compiled package artifacts.
- **Graph replica scale:** paging/batching strategy for large source graphs over the
  Cypher API; acceptable run-time budget before considering a storage-level option
  (rejected for live sources, but possible for an offline snapshot of a quiesced env).
- **Baseline definition (C3a):** how the known subgraph/baseline is declared and
  diffed for reset.
