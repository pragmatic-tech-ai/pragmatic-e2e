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
