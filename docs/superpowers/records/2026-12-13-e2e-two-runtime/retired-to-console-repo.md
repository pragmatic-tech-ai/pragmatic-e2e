# Retired from e2e to the console repos (migrate-and-retire ruling)

| Former file:line | What it asserted | Console repo |
|---|---|---|
| tenant-provisioning-service.test.ts:146-166 | Provision records Owner in TenantAccountIndex, ForgetTenant removes it | pragmatic-platform-admin |
| tenant-provisioning-service.test.ts:182-200 | ForgetTenant tolerates session-revoker / index write failures (injected failing fakes) | pragmatic-platform-admin |
| tenant-provisioning-service.test.ts:202-231 | Provision ensures realm, seeds authenticating Owner, record holds no password/token/CA (in-process realm set + directory) | pragmatic-platform-admin |
| tenant-provisioning-service.test.ts:233-289 | Failures leak no secrets and leave no record; fail-fast on unknown client/duplicate; re-provision rejected (spy admin clients, fake IdP) | pragmatic-platform-admin |
| tenant-provisioning-service.test.ts:291-344 | ResetOwnerPassword realm authentication, unknown tenant / no owner / missing IdP / refused / unreachable error classes | pragmatic-platform-admin |
| tenant-provisioning-service.test.ts:380-406 | Revoke failure after reset yields sessionsRevoked=false + warning; refused IdP reset ends no session (injected revokers) | pragmatic-platform-admin |
| tenant-provisioning-service.test.ts:408-472 | Transport error code classification (nothing changed vs may have been applied); in-flight reset lock (gated fake client) | pragmatic-platform-admin |
| tenant-provisioning-service.test.ts:474-523 | In-hive mode records tenant + owner email, starts no IdP (NeverIdp fake, account index) | pragmatic-platform-admin |
| tenant-oidc-clients.test.ts:334-353 | TenantOidcClients reuse within TTL / registered once per process / rotate after TTL against pg-mem SqlSecretStore + TenantAdminClientRegistry with an injected clock and recording admin client (black-box twin: named skip, needs rotation-state endpoint) | pragmatic-tenant-admin (tenant-OIDC-client service; tenant-plane code consumed by it) |
| tenant-oidc-clients.test.ts:355-368 | A fresh TenantOidcClients over the same stores reuses the secret and registers once more (in-process store + recording admin client) | pragmatic-tenant-admin |
| tenant-oidc-clients.test.ts:370-396 | Missing stored secret mints a fresh one; corrupt rotatedAt counts as aged (Registry.Put state injection) | pragmatic-tenant-admin |
| tenant-oidc-clients.test.ts:435-446 | Failed IdP registration (ThrowingAdminClient) rejects without the secret in the error | pragmatic-tenant-admin |
| http-rollout-client.test.ts:153-157 | HttpRolloutClient throws RolloutUnavailableError when the channel is unreachable (dead port) | pragmatic-tenant-admin (tenant-api/http-rollout-client) |
| http-rollout-client.test.ts:160-186 | Request shape: bearer only in Authorization header, adopt POST/status GET routes, hive id URL-encoded (StubChannel fake HTTP server as subject) | pragmatic-tenant-admin |
| http-rollout-client.test.ts:188-201 | 5xx maps to RolloutUnavailableError without leaking body/token (StubChannel) | pragmatic-tenant-admin |
| http-rollout-client.test.ts:203-218 | Client refuses a call for a hive other than the bound one, sending nothing (StubChannel) | pragmatic-tenant-admin |
| http-rollout-client.test.ts:220-234 | Malformed 200 payload -> RolloutUnavailableError for manifests/status (StubChannel) | pragmatic-tenant-admin |
| http-rollout-client.test.ts:237-323 | LedgerFor: parse + limit URL, reject malformed/bad-action/bad-hive elements, other-hive refusal, field reprojection dropping tenantId/id, NaN limit clamp (StubChannel) | pragmatic-tenant-admin |
