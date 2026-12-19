# e2e v1 — execution ledger

Tracks v1 lanes. Source of truth over any recollection; trust this + `git log`.
Plan: `2026-12-15-automated-platform-integration-test-runs-plan.md`.

v1 = first green: runner + single test identity + journey 1 + Loki. No impersonation,
no replica (those are v2).

| Lane | Task | Hive? | Status | Commits / notes |
|------|------|-------|--------|-----------------|
| C1 | Runner skeleton: CLI, run dir, result.json, logging | no | **done** | 09401a6 |
| C2 | Target profiles + staff guard (fail-closed) | no | **done** | f6a8248 |
| C4 | Suite/test harness + status/stop + cleanup hook | no | **done** | 7ae187d (fixed C1 .gitignore bug) |
| C5 | Env teardown on every exit path (actual) | yes | todo | dep: C3a; cleanup HOOK already in C4 |
| A1 | e2e tenant + test IdP realm + agent service account | yes (RC) | todo | foundational — NEXT |
| A5a | One seeded source-local test user | yes | todo | dep: A1 |
| C3a | attach mode (baseline reset) | yes | todo | dep: C2, standing e2e env |
| D1 | Grafana + Loki + Alloy on the hive | yes (RC) | todo | — |
| D2 | Point platform + runner at Loki | yes | todo | dep: D1, C1 |
| E1 | Journey 1 — view graph data (attach) | yes | todo | dep: A1, A5a, C1–C5, D2 |

Sequential (device limit: one RC/hive run at a time). Code-only lanes (C*) can be
authored off-hive; anything that builds/tests against the hive, or provisions on the
real deployment, runs as its own RC session on hive-laptop.
