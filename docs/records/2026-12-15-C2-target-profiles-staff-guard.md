# C2 - Target profiles + staff guard (execution record)

Plan: C2; spec 4.4 (staff guard) and 4.5 (staff only a read-only replica source).

## What landed
- `config/targets.json`: checked-in config with `allowedTargetTenants`, `staffTenants`, `profiles`.
  Profile = name, tenant, environment, graphWs, consoleApi, `secrets` (logical name -> reference name).
  Fixtures use `*.placeholder.invalid` hosts and placeholder ids: `e2e` (valid test target) and
  `staff-guard-fixture` (staff tenant, present only to prove refusal). Real values are filled when the e2e tenant is provisioned.
- `src/targets/target-profile.ts`: `TargetProfile`, `TargetConfig` types.
- `src/targets/target-profiles.ts`: `TargetProfiles` loader/validator. Strict key sets (unknown keys such as
  `password` rejected), secret references must match `^[A-Z][A-Z0-9_]*$` (a value fails and is never echoed),
  URLs must have the right scheme and no userinfo or token-like query params, unique names, non-empty staff list.
- `src/targets/staff-guard.ts`: `StaffGuard.CheckTarget` throws `StaffGuardRefusal` unless tenant is on the
  allowlist AND not a staff tenant. Missing profile, empty tenant, empty staff list all refuse. Staff wins over allowlist.
  Tenant comparison is trim + case-insensitive.
- Runner: `e2e run <suite> --target <profile>` loads config and runs the guard before the suite executes.
  Any failure (unreadable config, invalid config, unknown profile, staff, non-allowlisted) refuses: exit code 3,
  `refused: <reason>` on output, and an `error`-status result.json with zero tests (`SuiteRunner.Refuse`).
  The profile name is threaded into result.json `target`.
- `TestSuite.RequiresTarget?`: suites that act on an environment are refused when `--target` is absent.
  `self-test` is `false`, so it still runs with `target: "unset"`.

## Tests
`src/targets/tests/*.test.ts`, `src/cli/tests/cli.test.ts`: 19 passing in total; typecheck and build clean.

## Seam for v2 (spec 4.5)
`StaffGuard.ReplicaSourceAllowlist` (empty) and `CheckReplicaSource` (always refuses in v1) mark where a read-only
staff replica source will be admitted, under a separate narrowly-scoped credential. Not consulted by `CheckTarget`.

## Deferred / risks
- Secret resolution "by name from hive-local" is only modelled as references; the resolver comes with the lane that first needs a secret.
- Staff identity is a tenant list in config; if staff is ever addressed by another alias (realm, host), extend `staffTenants` or add host checks.
- The guard checks the profile, not live endpoints: a profile whose endpoints point at staff infrastructure under a
  non-staff tenant name would pass. Later lanes should verify tenant identity from the connected endpoint.
- Real tenant ids are placeholders to be replaced at e2e tenant provisioning (also must stay out of `staffTenants`).
