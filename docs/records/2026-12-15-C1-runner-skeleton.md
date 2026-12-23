# C1 — Runner skeleton (run dir + result.json + logging)

Status: done. Scope: skeleton only (no target profiles/staff guard C2, no status/stop C4, no isolation modes).

## What was built
- ESM TypeScript Node project, strict tsconfig. No runtime deps. Dev deps: typescript, tsx, @types/node (all installed fine from npm).
- `e2e run <suite>` CLI (`src/index.ts` -> `Cli`). `status` / `stop` print "not yet implemented" and exit 2.
- `RunDirectory` creates `runs/<run-id>/` (id = `yyyymmdd-hhmmss-xxxx`, UTC timestamp + 4 hex random), owns `run.log`, per-test logs `<suite>/<test>.log`, and `result.json`. `WriteResult` validates before writing.
- `RunLogger`: one JSON line per event `{ts, level, message, ...fields}`; per-test loggers write their own file and mirror into `run.log` with a `test` field.
- `ResultBuilder`: builds, counts, derives status and validates the spec 6.2 schema (exact key set and order, enums for status/mode).
- `SuiteRunner`: runs a suite sequentially, a thrown test = failed (message in `failure`); run status failed if any failed, `error` if the runner itself throws. Target defaults to `unset`, mode to `attach` (real wiring is C2/C3).
- `self-test` suite: two trivial passing tests.

## Layout
- `src/index.ts`, `src/cli/cli.ts`
- `src/logging/run-logger.ts`
- `src/runs/{run-directory,result}.ts`
- `src/runner/{suite-runner,test-case}.ts`
- `src/suites/{self-test-suite,suite-registry}.ts`
- Tests: `src/{cli,runs,runner}/tests/*.test.ts`

## Decisions
- OOP only; no module-level functions or mutable state. The one top-level statement is the bin entry in `index.ts`.
- Test runner: `node --test` via `tsx` (matches sibling repos). Tests excluded from the `tsc` build.
- Aborted status is in the enum but nothing produces it yet (C4 stop sentinel).
- Per-test log path in result.json is relative to the run dir, e.g. `self-test/always-passes.log`.

## How to run
- `npm install && npm test` ; `npm run typecheck` ; `npm run build`
- `npm run e2e -- run self-test` or `node dist/index.js run self-test`; exit 0 if passed, 1 otherwise, 2 for usage errors.

## Results
- 7/7 unit tests pass; typecheck and build clean; `e2e run self-test` emits a valid result.json plus logs.

## Deferred / risks
- Target/mode flags (`--target`, `--mode`), staff guard, status/stop, sentinel and teardown (spec 6.3/6.4) belong to C2-C4.
- Test timeouts and an `aborted` path are not implemented.
- The logger uses sync appends (simple, ordered); fine at this scale.
