# Journey 1 — graph materialization end-to-end (runbook + outcome)

Proves the full authoring journey renders a live graph: the Owner signs in realm-native,
contributes a TODL solution to a named graph in a hosted dev environment, and the Plexus
graph viewer reads the **live Cypher graph** back and projects nodes.

## What this catches (the gap it closes)

"Contribute to graph" fills the environment's **named-graph package registry**
(`GraphProtocol` / `DevGraphStore`). Nothing used to compose those packages into the
**live Cypher graph** (`CypherProtocol`) that the viewer reads — so the viewer rendered
empty even though the contribute "succeeded". Fixed in `pragmatic-env-server` by
`DevLoadedGraphHost`, which composes the contributed packages into an in-memory
`GraphEngine` on `graph/contribute` and serves dev `cypher/query` from it (non-fatally:
a contribution that fails to compose keeps the previous live graph). First shipped in
**env-server 0.1.7**, platform release **0.1.0-early.64**.

## Preconditions

- A hosted hive on a platform release whose `pragmatic-env-server` component is ≥ 0.1.7
  (verify: the release manifest's `images.pragmatic-env-server.digest` in the control
  plane; the running pod image on the placement cluster).
- A disposable tenant (tags `temporary` + `teardown`) with a realm owner.

## Steps (all governed actions are `platform` console, autonomous on a temporary tenant)

1. **Environment** — `platform.environment.create` `{id:<tenant>}` body `{environment:<env>}`.
   A **fresh** env pins the newest Verified release's env-server at bring-up. NOTE: an
   **existing** env keeps its original pin; re-creating the same env name is a no-op, so to
   adopt a newer env-server you create a *new* env (see Known gaps).
2. **Graph** — `platform.graphs.create` `{id:<tenant>}` body `{environment:<env>, name:<graph>}`.
   The contribute targets a graph that must already exist.
3. **Contribute** — run the Plexus spec `e2e/journey/journey-realm.spec.ts`: the Owner signs
   in realm-native and drives the real "Contribute to graph" command for the active solution.
4. **View** — run `e2e/journey/journey-view.spec.ts`: opens the deployed graph through the real
   `GraphViewerService` (lazy — pre-warmed by the spec) and asserts `nodeCount > 0`, then writes
   a screenshot of the rendered viewer.

### Plexus journey spec environment (realm-native against a hosted hive)

Run from `apps/plexus` (uses the built Electron app; env-server changes need no Plexus rebuild):

```
SP_JOURNEY_E2E=1
PLEXUS_E2E_SIGN_IN=realm
PLEXUS_E2E_OWNER_EMAIL=owner@<tenant>-<slug>.hives.pragmatic-tech.ai
PLEXUS_E2E_OWNER_PASSWORD_FILE=<file with the realm owner password>
PLEXUS_E2E_REALM_ISSUER=https://<tenant>-<slug>-idp.hives.pragmatic-tech.ai/realms/<tenant>
PLEXUS_E2E_DESKTOP_CA_FILE=<hive CA bundle pem>          # injected as NODE_EXTRA_CA_CERTS
PLEXUS_E2E_IDP_LOGIN=browser                             # tenant IdP serves a JS login page
PLEXUS_E2E_IDP_INSECURE_TLS=1
PLEXUS_JOURNEY_ENVIRONMENT=<env>
PLEXUS_JOURNEY_GRAPH=journey-graph
PLEXUS_JOURNEY_CONSOLE_ADDRESS=https://<tenant>-<slug>.hives.pragmatic-tech.ai
PLEXUS_JOURNEY_SHOT_FILE=<output screenshot path>        # journey-view only
```

- The realm owner password is obtained via the governed `platform.tenant-realm.reset-owner-password`
  (autonomous) and written to a mode-0600 file; never logged.
- `PLEXUS_JOURNEY_CONSOLE_ADDRESS` is required for a hosted hive — platform discovery cannot
  resolve a hosted-hive owner by email.

### Verify the env-server image on the placement cluster (read-only)

```
kind export kubeconfig --name pragmatic-hosted-<placement>
kubectl get deploy -n pragmatic-env-<env> -o wide   # IMAGES column = env-server digest
```

## Teardown

`platform.tenant.delete` `{id:<tenant>}` (autonomous on a temporary tenant) cascades the
tenant's envs, graphs and hive, freeing the placement slot.

## Outcome (2026-12-23 run)

- Fix shipped: env-server PR #1 → 0.1.7 (index digest `sha256:d8e3503e…`) → release early.64
  (signed + `state: verified` in `records_manifests`).
- Env `journey1-dev2` on tenant `j1-graph-20261222` brought up on 0.1.7; graph `journey-graph`
  created; `journey-realm` **passed**; `journey-view` **passed** with `nodeCount > 0`.
- The viewer renders the contributed Northwind graph (`Chai`, `northwind.Product`,
  `northwind.Order`, order `10248`) — previously empty.

## Known gaps (filed as Features in Project #1)

1. **No governed env-roll.** An existing environment keeps its original release pin;
   `platform.environment.create` on it is a no-op, and there is no autonomous action to roll a
   running env onto a newer Verified release. The only governed way to pick up a new env-server
   is to create a *fresh* env. A `platform.environment.restart` / `…redeploy` (autonomous on a
   temporary tenant) that re-pulls the newest Verified pin would close this.
