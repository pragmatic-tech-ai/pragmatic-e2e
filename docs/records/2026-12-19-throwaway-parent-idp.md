# Throwaway parent IdP per run (federated-login suite)

Design: project file `identity/2026-12-19-federated-login-journey-test-design.md` section 10.

## Flow (set `PRAGMATIC_E2E_FEDERATION_PLAN` and `PRAGMATIC_E2E_PARENT_TARGET_FILE`)
1. `Setup` starts a run-scoped `pragmatic-tenant-idp` + its own Postgres in docker
   (`PRAGMATIC_E2E_PARENT_IDP_IMAGE`, pin a tag; `PRAGMATIC_E2E_PARENT_IDP_HOST`, default `localhost`),
   waits for health and writes a `ParentTarget` `{AdminUrl, PublicIssuerBase, CaPem, AdminToken}` (mode 0600)
   to the target file.
2. The agent triggers the governed actions (`platform.tenant.create` tagged `temporary`+`teardown`,
   `gating.set`, `placement.request`, `provision.run`, `org-operators.seed`) passing that target as the
   per-call parent target, then writes the `FederationPlan` to the plan file. The harness holds no console
   credentials, so it does not call the actions itself (approach (c), as in `ExternalFederationProvisioner`).
3. The plan is checked: its parent issuer must equal this run's throwaway parent and must not be under
   `pragmatic-tech.ai`. Assertions A-D then run unchanged.
4. `Teardown` removes both containers, the network and the secret files, on every exit path.

## Safety
`ParentTargetGuard` refuses (https required) any admin URL, issuer base or plan issuer that is
`pragmatic-tech.ai` or a subdomain (the production parent is `login.pragmatic-tech.ai`). The harness never
writes to a parent it did not start.

## Open
- The console's per-call parent-target request field names are owned by the console lane; `ParentTarget`
  uses the section 10.2 names. Align if they differ.
- The test tenant's kind cluster must reach `PublicHost:port` of the throwaway parent; set
  `PRAGMATIC_E2E_PARENT_IDP_HOST` to an address both sides resolve (not `localhost`) for a live run.
