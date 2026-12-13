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
| agent-channel-host.test.ts:61-105,656-657 | Suite run twice: AgentChannelHost over in-process LocalAgentChannelBackend and over RemoteAgentChannelBackend via an in-process InternalHost + InternalApiClient (host construction as the subject; black-box now runs once against the real channel URL) | pragmatic-platform-admin (local backend/internal host) and pragmatic-platform-edge (remote backend) |
| agent-channel-host.test.ts:183-209,211-220,222-227,268-272 | Selected-target 200/404 and snapshot 204 recorded, via in-process PlatformDeploymentRegistry (RolloutFixture, Publish/Gate/SelectTarget, StatusFor store read-back) | pragmatic-platform-admin |
| agent-channel-host.test.ts:321-385 | Adoptable lists only gated versions; status equals StatusFor; adopt records selection (TargetFor); non-gated/unpublished/withdrawn/registry-release adopt refused with generic 403 (Publish/Gate/SetWithdrawn/ImportRelease state injection) | pragmatic-platform-admin |
| agent-channel-host.test.ts:426-438 | Ledger rows tenant-safe and equal to LedgerForHive (in-process registry comparison; black-box twin covers DTO shape + limit) | pragmatic-platform-admin |
| agent-channel-host.test.ts:462-483,527-540,548-554 | Console advert stored in ConsoleAdvertRegistry; ownerResetAt from injected ConsoleOwnerResets; 404 with no receiver configured; 413 advert not stored (receiver/registry construction + store inspection) | pragmatic-platform-admin |
| agent-channel-host.test.ts:500-520 | 409 hive without console; fixed-sentence 400 for invalid advert (directory.SetHiveConsole state injection; registry non-storage check) | pragmatic-platform-admin |
| agent-channel-host.test.ts:556-651 | verify-domain: FakeDomains IConsoleDomainVerifications as subject; cross-hive bearer 401 with in-process registered second hive; each verification error mapped to its fixed text; malformed verify body; advert carrying domainVerifications | pragmatic-platform-admin |
