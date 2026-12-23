# C4 - Suite/test harness + control (execution record)

Plan: C4; spec 6.3 (control surface) and 6.4 (cleanup guarantee).

## What landed
- `TestCase`: optional `TimeoutMs`, `Setup`, `Teardown`. `TestSuite`: optional `TestTimeoutMs`, `Setup`, `Teardown`. C1 interfaces unchanged otherwise.
- `SuiteRunner`: sequential, ordered; per-test timeout (override > suite `TestTimeoutMs` > `SuiteRunnerOptions.DefaultTimeoutMs` > 60 s).
  A timed-out test is recorded `failed` with `timed out after Nms` in its log and result.json `failure`; the run continues.
  Test teardown always runs after its test (also after failure/timeout); a teardown throw fails the test.
- Cleanup (6.4): one teardown path in a `finally` in `Run`: suite `Teardown`, then `SuiteRunnerOptions.Cleanup` (`RunCleanup.Cleanup(log)`),
  each attempted even if the other throws. Covers pass, fail, abort and crash (suite Setup/Tests() throw -> status `error`).
  A teardown failure turns an otherwise passed/failed run into `error` (aborted stays aborted). Later lanes plug baseline reset / env destroy into `RunCleanup`.
- Stop: `RunDirectory.StopFile` (`stop`) sentinel, `StopRequested()`. Checked before each test; once seen, remaining tests are recorded `skipped`, run status `aborted`, teardown runs.
- `RunControl` (`src/runs/run-control.ts`): `Status(runId)` (finished = result.json present; running = dir without result.json; else unknown) and `RequestStop(runId)`.
  Run ids are pattern-validated (no path traversal).
- CLI: `e2e status <run-id>` prints result.json or `running`; `e2e stop <run-id>` writes the sentinel (no-op message for finished runs). Unknown id: exit 2.
- Fix of a C1 defect: `.gitignore` `runs/` also matched `src/runs/`, so `result.ts`/`run-directory.ts` were never committed. Anchored to `/runs/`; `src/runs/*` now tracked.

## Tests
`src/runner/tests/harness.test.ts` (timeout, hook order, stop -> aborted + teardown, teardown on throw, failing teardown, status running/finished), updated `cli.test.ts`. 25 passing; typecheck and build clean.

## Limits / notes
- A timed-out test body cannot be cancelled (no AbortSignal yet); it is abandoned and may keep running in the background.
- Stop is only observed between tests, not mid-test. `status` has no interim result.json while running.
- A hard-killed process (SIGKILL) cannot run teardown; signal handlers are not installed here.
