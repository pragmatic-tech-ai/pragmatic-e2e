#!/usr/bin/env bash
# One command to run the acceptance suites against a LIVE, already-running hive (E2E_BACKEND=standing) — no kind cluster
# is stood up and no hive is placed through the host agent. You start this on hive-laptop; the results land on disk and
# nothing has to tail the raw output.
#
#   bash acceptance-run.sh [spec ...]
#
# With no spec arguments it runs sp0, sp1 and access-control. Specs run ONE AT A TIME: the live-loop client stack is a
# singleton on the host (fixed container name and ports), so overlapping specs would corrupt each other's state.
#
# Configuration (point it at your hive). Put these in acceptance-runs/standing.env (gitignored) or the environment:
#   E2E_STANDING_CONSOLE_URL     the tenant console origin, e.g. https://console.<label>.hives.pragmatic-tech.ai
#   E2E_STANDING_REALM_ISSUER    https://idp-<tenant>.<baseDomain>/realms/<tenant>
#   E2E_STANDING_PLATFORM_ADDRESS the platform edge Plexus is pointed at
#   E2E_STANDING_OWNER_EMAIL     the tenant owner's sign-in
#   E2E_STANDING_PASSWORD_FILE   a FILE holding the owner password (never the value)
#   E2E_STANDING_CA_FILE         the hive's dev CA bundle (trusted process-wide via NODE_EXTRA_CA_CERTS)
#   PRAGMATIC_PLEXUS_REPO        the pre-built Plexus checkout (sp0's client runtime)
#   E2E_STANDING_BASE_DOMAIN     optional; defaults to the console host minus its first label
# A throwaway test environment is created on the hive for the run and deleted on teardown; your own environments are not
# touched.
set -u

RUN_DIR="${ACCEPTANCE_RUN_DIR:-acceptance-runs}"
STANDING_ENV="$RUN_DIR/standing.env"
DEFAULT_SPECS="src/e2e/acceptance/tests/sp0-acceptance.test.ts src/e2e/acceptance/tests/sp1-acceptance.test.ts src/e2e/acceptance/tests/access-control-acceptance.test.ts"

mkdir -p "$RUN_DIR"

# Optional config file, kept out of the repo.
if [ -f "$STANDING_ENV" ]; then
    # shellcheck disable=SC1090
    . "$STANDING_ENV"
fi

export E2E_LIVE=1
export E2E_BACKEND=standing

# Trust the hive's dev CA for every TLS client (https console, wss runtime) without threading a certificate per client.
if [ -n "${E2E_STANDING_CA_FILE:-}" ]; then
    export NODE_EXTRA_CA_CERTS="$E2E_STANDING_CA_FILE"
fi

if [ "$#" -gt 0 ]; then
    SPECS="$*"
else
    SPECS="$DEFAULT_SPECS"
fi

AGGREGATE="$RUN_DIR/acceptance.log"
EXIT_CODES="$RUN_DIR/exit-codes.tsv"
: > "$AGGREGATE"
: > "$EXIT_CODES"

overall=0
for spec in $SPECS; do
    base="$(basename "$spec")"
    base="${base%.test.ts}"
    spec_log="$RUN_DIR/$base.log"
    echo "=== acceptance: $spec ===" | tee -a "$AGGREGATE"
    # Per-spec log for the summary to parse; the aggregate keeps the full transcript for grep.
    npx tsx --test "$spec" 2>&1 | tee "$spec_log" >> "$AGGREGATE"
    rc="${PIPESTATUS[0]}"
    printf '%s\t%s\n' "$spec" "$rc" >> "$EXIT_CODES"
    [ "$rc" -ne 0 ] && overall=1
done

# Compact, content-bounded result: writes result.json + result.txt and prints result.txt.
npx tsx src/bin/acceptance-summary.ts "$RUN_DIR"

echo
echo "Full logs: $AGGREGATE (and per-spec $RUN_DIR/<spec>.log). Summary: $RUN_DIR/result.txt"
exit "$overall"
