# A1 — e2e tenant + identity provisioning (grounding, 2026-12-15)

Grounded against `dev-kit/docs/platform-model/agentic-identities-guide.md` and
`pragmatic-platform-admin/src/control-plane-host.ts`. A1 is a real multi-step
provision on the production platform (staff hive `pragmatic-001`). The agent acts as
`agent:coordinator` via `pragmatic-act`; some steps are **owner-only by design**.

## Automatable by the agent (supervised → Eugene approves each in the console)

1. **Ledger client** (only if no suitable one exists): `ledger.client.create` + a plan
   grant carrying the **CreateTenant** entitlement. `platform.tenant.create` runs the
   `OperatorEntitlementGate(create-tenant)` against the `clientId`, so the tenant must
   be billed to a client that holds that entitlement.
2. **Tenant:** `platform.tenant.create` body `{ id, displayName, clientId, ownerEmail }`.
   Returns the tenant with the **owner one-time password revealed exactly once**
   (never logged/stored). Reserved id prefixes are refused.
3. **Hive placement:** either place on an existing hive, or `platform.hive.create`
   `{ id, tenantId, displayName, cluster, registry, trustRootRef? }` for a dedicated one.
4. **Wire the new tenant console into `act.json`** (manual, quick — §7.3 of the guide:
   `put-application` + add the console entry + `/mcp` reconnect). Until this is done,
   `pragmatic-act` cannot see the e2e tenant's console.
5. **Environment:** `tenant.environment.create` `{ name, type, template }` on the e2e
   tenant console → the standing e2e environment (attach mode's target).
6. **Graph:** `platform.graphs.create` / `tenant.graphs.create` for the env's graph.

## Owner-only (ceiling `none` / manual — the agent CANNOT do these)

- **Mint the dedicated e2e agent identity** (guide §8 — this is spec §8.1's test agent):
  1. KMS key `e2e-agent-assertion` in `pragmatic-ops/europe-west3/mvp-ops`
     (`ASYMMETRIC_SIGN`, `EC_SIGN_P256_SHA256`); grant its SA `signerVerifier` +
     `publicKeyViewer` on that key only.
  2. `KmsEcSigner.Create(...).PublicJwk` → the public JWK (kid = RFC 7638 thumbprint).
  3. `staff-idp-admin.sh add-service-account e2e-agent` piping the **public** JWK.
  4. `add-mapping` the **narrowest** roles (e.g. the e2e tenant's `environment-admin`
     and graph read) — not operator.full.
  5. A separate `act.json` (`PRAGMATIC_ACT_CONFIG`) with `clientId: "e2e-agent"`;
     register a second MCP `pragmatic-act-e2e`.
  Its audit subject is `agent:e2e-agent`. It can never reach a `none` action either.
- **Realm accounts / token issuance** for the e2e realm (`tenant.realm.* = none`) and
  **secrets** (`put-secret = none`) — owner-driven.
- The **owner password** from step 2 — keep it safe, never in a log/commit/message.

## Parameters (decided by Eugene, 2026-12-15)

1. Tenant **id / displayName**: `pragmatic-e2e` / "Pragmatic E2E".
2. **ownerEmail**: `eugene@pragmatic-tech.ai` — tenant owner is always the pragmatic
   platform admin (only one today, Eugene).
3. **clientId**: reuse the **same ledger client as the `pragmatic` tenant** (that
   client will then back 2 tenants). The RC session confirms the exact client id via
   the ledger before queueing `tenant.create`.
4. **Hive**: **shared** — place on the existing hive-laptop hive; no `hive.create`.
5. **e2e-agent identity**: **mint together** (pair with Eugene on the §8 steps).

## Guardrail

The staff tenant `pragmatic-001` is never a run **target**. The e2e tenant is the only
target. (Staff may later be a read-only replica **source** under a separate Inspect-only
credential — v2, spec §4.5.)
