# Gap ledger and DB-assertion policy (Task 5)

Branch `feat/e2e-two-runtime-harness`. Consumed by Tasks 8-10 (per-suite migrations).
Scope swept: `src/e2e/consoles`, `src/smoke`, `src/live-loop` (plus a grep of `src/e2e/{capstones,cluster}` for in-process stores).

Classes:
- **a** API/agentic read: same state observable through a server-runtime API or `/api/automation` action.
- **b** client-runtime UI assertion: user-visible outcome, move to a Plexus assertion.
- **c** needs a test-only inspection endpoint (owner-approved console-repo change; NOT built here, `src/runtime/server/inspection-client.ts` deliberately not created).
- **keep** e2e-owned infra probe (kubectl / filesystem of the e2e-owned stack) that stays a server-runtime probe.
- **needs-judgment** assertion-vs-setup could not be settled from the code alone.

Finding up front: no test today asserts against a live Postgres through SQL. `KubectlLoopDatabase` is only exercised with a fake `IExecFile`; its production path (`db-exec`) is a mutation/setup command, not an assertion. The "database" assertions that must be preserved are reads of in-process stores (pg-mem-backed or in-memory) constructed from `pragmatic-tenant-plane` / console repos. Those die with the tenant-plane import and are the real gap.

Endpoint names below are best-known targets and must be verified against the server runtime / console APIs by the migrating task; where an endpoint is only presumed it says "(verify)".

## Ledger

| file:line | asserts | class | target endpoint/action or note |
|---|---|---|---|
| `src/live-loop/tests/loop-stack-adapters.test.ts:69-78` | `KubectlLoopDatabase.Exec` runs psql in the env DB pod via kubectl, SQL passed as last arg, row count parsed from command tag (fake IExecFile) | keep | e2e-owned unit of the kubectl probe; no tenant-plane import; stays as is |
| `src/live-loop/tests/loop-stack-adapters.test.ts:81-85` | psql failure reports only ERROR lines, never the statement/command line | keep | same; secret-hygiene check on the probe |
| `src/live-loop/tests/loop-orchestrator.test.ts:223-226` | `DbExec` forwards the SQL to `ILoopDatabase`, returns `{ok,rowCount}`, logger never contains the SQL (FakeDatabase) | keep | orchestrator contract test; the DB is a fake, no backend state asserted |
| `src/live-loop/loop-orchestrator.ts:302-305` (`DbExec`) | not an assertion: mutates runtime DB via psql (setup lever) | keep | stays a setup probe; if a suite needs to READ DB state after it, add that read as (a) or (c) in that suite's row |
| `src/e2e/consoles/tests/environment-service.test.ts:825,829` | OIDC client `envfed` exists in the IdP client store after register, absent after `Service.Delete` (`SqlIdpClientStore.Find`) | a | IdP admin API list/lookup of clients (`IdpAdminClient` read side; verify) or the console env-delete result; if the IdP exposes no client read: **c** |
| `src/e2e/consoles/tests/environment-service.test.ts:1285-1289` | created env's OIDC client authenticates with its secret, rejects secret+'x', redirect allow-list accepts exact URI (with environment hint) and rejects the bare one (`clients.Authenticate/Find`) | a | behavioural: real IdP token endpoint (client_credentials / auth-code with wrong secret) + authorize endpoint redirect_uri validation; redirect allow-list not directly readable -> **c** for the list contents, the rejection itself is (a) |
| `src/e2e/consoles/tests/environment-service.test.ts:1472-1473` | bound in-cluster Create: client authenticates, redirect allow-list holds the https browser redirect_uri | a | same as 1285-1289 |
| `src/e2e/consoles/tests/environment-service.test.ts:549,566,614,623,665,688,699,793,804,1352,1413,1430,1455` | `Registry.Get(name).status` is Running/Failed/Stopped after Create/Start/Stop/Reconcile (in-process JSON `EnvironmentRegistry`) | a | environment list/get on the platform admin API (`/api/environments` family; verify); status shown in the console UI is the (b) twin |
| `src/e2e/consoles/tests/environment-service.test.ts:967,1006,1212,1220,1237,1758` | registry record `type`, `List().length`, bound-record equality, absent-after-failed-bind/cloud/in-hive | a | environment list/get on the platform admin API (verify) |
| `src/e2e/consoles/tests/environment-service.test.ts:1353` | persisted registry record never contains the OIDC secret | c | no API returns the raw persisted record; secret-hygiene on API responses is (a), on-disk persistence needs inspection endpoint or a keep-probe on the stack data dir |
| `src/e2e/consoles/tests/environment-service.test.ts:1053-1183` (`Registry.Put` of type Runtime) and `Registry.Put` at 637,695,709,717,758,770,788,799,810,841,856,886,1397,1485,1584,1617,1685 | not assertions: seeding records into the in-process registry as preconditions | needs-judgment | setup, not assertion; migration must reach the same precondition through real API calls (create env, then transition) or the case is unreachable black-box: flag the unreachable ones **c** (state-injection) |
| `src/e2e/consoles/tests/tenant-oidc-clients.test.ts:290` | client secret returned by `TenantOidcClients.For` equals the durable `SqlSecretStore` value | c | durable secret store content is not exposed; behavioural twin (the minted secret signs in at the IdP) is (a) |
| `src/e2e/consoles/tests/tenant-oidc-clients.test.ts:345,351` | `TenantAdminRegistry` `rotatedAt` recorded, then changes after TTL-driven rotation | c | no API exposes rotation timestamps; behavioural twin (secret changes after TTL, IdP re-registration count) is (a) via IdP admin/`/api` (verify) |
| `src/e2e/consoles/tests/tenant-oidc-clients.test.ts:375,391-393` | seeds / corrupts the durable registry record (`Registry.Put`, stale `rotatedAt`, missing secret) then asserts mint/rotate behaviour | c | state-injection into the durable store; not black-box reachable. Flag **c** (inspection/seed endpoint) or retire the case as unit-level (owner decision) |
| `src/e2e/consoles/tests/tenant-oidc-clients.test.ts:428-429` | desktop client's secret in the durable store and its registry record exist | c | same as :290 |
| `src/e2e/consoles/tests/tenant-oidc-clients.test.ts:443` | failed IdP registration: error text excludes the secret read back from the durable store | c | error-text half is (a) (API error body); reading the stored secret to compare needs **c** |
| `src/e2e/consoles/tests/tenant-oidc-clients.test.ts:285-327,402-415,422-426` | `TenantOidcClients.For/ClientFor` results (issuer, discovery, redirect, fixed tenant claim, host->tenant, concurrency mints one secret) | a | observable at the console sign-in surface: OIDC begin/redirect URL and callback; "exactly one registration" via IdP admin client list (verify) |
| `src/e2e/consoles/tests/tenant-oidc-clients.test.ts:302-318` | full sign-in Begin -> real login page -> Complete yields seeded owner with tenant claim | b | Plexus/console sign-in flow assertion (owner signed in, tenant shown) |
| `src/e2e/consoles/tests/console-owner-resets.test.ts:251-267` | after owner reset: owner console + desktop tokens `Validate` -> null, other principal still valid, sockets/relays closed (in-memory `TenantSessions.Store`) | a | session validity via an authenticated API call returning 401 for the revoked token and 200 for another principal; closed sockets: live WS drop observed by the client (b) |
| `src/e2e/consoles/tests/console-owner-resets.test.ts:272-279` | reset ends sessions only in the reset tenant; same principal's session in another tenant survives | a | authenticated API call per tenant console: 401 vs 200 |
| `src/e2e/consoles/tests/console-owner-resets.test.ts:81-135` | `OwnerResetStore` Load/Record/Of/Forget semantics (marker file) | needs-judgment | pure in-process class unit, no backend state; confirm whether it belongs in e2e at all or in the console repo's own unit suite |
| `src/e2e/consoles/tests/tenant-provisioning-service.test.ts:365-376` | `ResetOwnerPassword` revokes owner browser+desktop sessions, others remain (`sessions.Store.Validate`) | a | provisioning/reset action on the platform API, then authenticated call with each token: 401 vs 200 |
| `src/e2e/consoles/tests/tenant-provisioning-service.test.ts:172-179` | `ForgetTenant` closes every connection of the tenant (captured via injected connection stub) | b | a connected client observes its socket close / is bounced to sign-in after tenant deletion |
| `src/e2e/consoles/tests/desktop-relay.test.ts:396-419,964,1217` | relay kit seeds sessions into in-memory store; `Store.Revoke(desktopToken)` and `RevokeAllFor` then assert relay behaviour | a | desktop-relay WS connect with token before/after revocation via the real relay endpoint; token issue via real sign-in (b) rather than store injection |
| `src/smoke/tenant-admin-smoke.ts:362-385` (`SeedSession`) | not an assertion: issues a console session directly into the console's Postgres sidecar via port-forward + `SqlSessionRepository` | needs-judgment | setup that bypasses sign-in; migrates to real sign-in (b) driven in the client runtime; if sign-in is unavailable in that env this seed stays a **c** (test-only session endpoint) |
| `src/smoke/control-plane-smoke.ts:236-248` | pg-mem `PgSession`/`OperatorSessions` backing the operator identity | needs-judgment | harness composition, not an assertion; disappears when control-plane is run as a real black-box server |
| `src/smoke/control-plane-smoke.ts:514,669` | reads runtime/demo env `secrets.json` from the data dir for the provisioned admin password to log in | keep | e2e-owned filesystem probe of the stack it launched (credential discovery, not an assertion); if the server runs remote, becomes **c** |
| `src/smoke/control-plane-smoke.ts:661-664` (`CheckPurpose`) | env's `environments.json` records `purpose` == expected | a | environment get/list API field `purpose` (verify) else **c** |
| `src/smoke/desktop-sign-in-smoke.ts:324-325,429` | reads platform `registry`/`tenants` JSON for owner email of the target env; `registry.Get(env)` record present | keep | e2e-owned data-dir probe used to locate credentials; record-present half is (a) env get API |
| `src/smoke/in-cluster-env-create-smoke.ts:346-352` | after Stop: namespace, PVC, secrets retained (`kubectl get pvc/secret/ns`) | keep | kubectl infra probe is the honest check |
| `src/smoke/in-cluster-env-create-smoke.ts:384,409,493` | scale / ready-replica count / marker file via `kubectl exec` (out-of-band scale flips listed status) | keep | kubectl infra probe; the "listed status flips" half is (a) env list API |
| `src/smoke/in-cluster-env-create-smoke.ts:524,576` | `registry.Load()` for in-process composition; namespace existence | keep | namespace via kubectl is the probe; registry composition is tenant-plane harness code, goes with the import removal |
| `src/smoke/in-hive-console-smoke.ts:760-768` | env namespace labels (hive id, pod-security baseline), tenant-console RoleBinding exists | keep | kubectl infra probe |
| `src/smoke/in-hive-console-smoke.ts:381-385,822-827,923` | prerequisites: namespace, agent-token secret, nginx ingress class, ClusterRoles, admission policies/bindings, namespace removal | keep | kubectl infra probe |
| `src/smoke/in-cluster-idp-smoke.ts:210,314,341`, `k8s-hive-smoke.ts:356`, `registry-provenance-smoke.ts:315`, `rollout-pull-smoke.ts:441,467`, `rollout-push-smoke.ts:298` | namespace/secret/pod existence and phase via kubectl | keep | kubectl infra probes |
| `src/smoke/rollout-pull-smoke.ts:271`, `rollout-push-smoke.ts:208`, `in-cluster-federation-smoke.ts:384`, `desktop-sign-in-smoke.ts:404-410` | `store.Load()` / `directory.Load()` / `registry.Load()` for in-process composition | needs-judgment | composition of tenant-plane objects, not assertions; any later `Get`/`List` on them must be re-expressed (a) when those smokes migrate; no assertion line found on these in this sweep |

Notes on uncovered ground: `src/e2e/capstones` and `src/e2e/cluster` import tenant-plane / in-memory provisioning but are outside this task's three directories; their store reads were not inventoried here and the owner of those suites must repeat this classification (flagged, not silently dropped). `src/live-loop` non-test files other than the orchestrator contain no state assertions.

## Summary counts (ledger rows, grouped lines counted once)

| class | rows |
|---|---|
| a (API/agentic read) | 9 (incl. split rows whose behavioural half is a) |
| b (client-runtime UI) | 2 |
| c (inspection endpoint) | 6 definite (`environment-service:1353`; `tenant-oidc-clients:290, 345/351, 375/391-393, 428-429, 443`) plus conditional c on `environment-service:1285-1289` allow-list contents and `SeedSession` |
| keep (e2e infra probe) | 15 |
| needs-judgment | 7 |

Row-level split assertions (one behavioural half a, one storage half c) are counted under the class that blocks the migration (c).

## Policy

A migration task (Tasks 8-10) is incomplete while any assertion in its suite's ledger rows is silently dropped. Each assertion must end in exactly one of four states, recorded in that task's report: re-expressed against a server API / `/api/automation` action (a); moved to a client-runtime Plexus assertion (b); retained as an e2e-owned kubectl/filesystem infra probe on the server runtime (keep); or explicitly flagged as a (c) gap with the proposed inspection endpoint, left as a named skipped/pending test rather than deleted. Needs-judgment rows must be resolved by the migrating task and written back into this ledger before it can be called done. Removing a test because its subject was an in-process class (state-injection, store internals) counts as dropping coverage unless the owner has approved retiring it as unit-level. No inspection endpoint is built by this plan; (c) items are raised to the owner for approval, and `src/runtime/server/inspection-client.ts` is created only once one is approved.
