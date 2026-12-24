# autonomous e2e journey graph seed fixture

`journey-seed.json` is the committed seed the autonomous e2e journey suite (`GraphDataSuite`)
contributes into its disposable graph, then reads back to assert ≥1 node
materialises over the live Cypher plane (the functional confirmation that the
hosted `pragmatic-env-server` composes contributed packages into the read graph).

It is the shape `JourneySeed.Parse` expects — an array of
`{ id, version, modelJson }` — where `modelJson` is the serialised own-only
`PackageDocument` of a compiled TODL package (what env-server composes into a
`GraphEngine`). A graph node is produced per **instance** node (`tier:"Instance"`,
`metaKind:null`); a schema-only package yields zero. This minimal seed carries one
concept, one model and one instance (`seed.t1`) plus a `Contains` edge, so
`MATCH (n)` returns one node.

## Source + regeneration

The model is `journey-seed.todl`:

```
namespace seed { concept Thing { } model Seed : seed { Thing t1 {} } }
```

It is compiled with `@pragmatic-tech-ai/todl`'s `compilePackage` (no
dependencies, self-contained — no `todl.system` reference), and
`JSON.stringify(outcome.package.document)` is the `modelJson`:

```js
import { compilePackage } from '@pragmatic-tech-ai/todl'
const out = compilePackage([], [{ uri: 'seed.todl', text: '<journey-seed.todl>' }], { id: 'seed', version: '1.0.0' })
const seed = [{ id: 'seed', version: '1.0.0', modelJson: JSON.stringify(out.package.document) }]
```

## Running the autonomous e2e journey with it (on the Linux/WSL e2e runner)

`ActJourneyProvisioner` shells out to the `pragmatic-act` CLI (POSIX), so the run
executes on the runner, not a Windows dev box. Point the suite at this fixture and
the main platform console:

```
PRAGMATIC_E2E_JOURNEY_CONSOLE=platform
PRAGMATIC_E2E_JOURNEY_CLIENT_ID=pragmatic
PRAGMATIC_E2E_JOURNEY_EMAIL_DOMAIN=hives.pragmatic-tech.ai
PRAGMATIC_E2E_JOURNEY_PUBLIC_ISSUER_BASE=https://journey-1-e2e-idp.hives.pragmatic-tech.ai
PRAGMATIC_E2E_JOURNEY_SEED_FILE=src/graph/fixtures/journey-seed.json

e2e run autonomous-e2e-journey --target autonomous-e2e-journey
```

The `graphWs` / issuer hosts are derived at run time from the tenant's placement
serving label (see `ActJourneyProvisioner`).
