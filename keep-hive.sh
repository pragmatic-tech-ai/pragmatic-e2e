#!/bin/sh
# Stands up a PERSISTING journey hive: runs the journey for one path, and the instant leg 5a
# (install-and-enrol) passes, SIGKILLs the run so the finally-clean never uninstalls the engine.
# The hive is left live + enrolled; tear it down later with `npm run journey:clean -- <run id>`.
# Usage: sh keep-hive.sh <path>   where <path> is enrolled|delegated
set -u
PATHARG="${1:?usage: keep-hive.sh <enrolled|delegated>}"
MARK="[install-and-enrol] passed in"
OUT="/tmp/keep-$PATHARG.out"

echo "keep-hive: starting journey --paths $PATHARG"
setsid sh -c "npm run journey -- --paths $PATHARG" > "$OUT" 2>&1 &
JPID=$!
echo "keep-hive: journey session pid $JPID (output $OUT)"

# 1) Wait for THIS run's folder, printed by the journey as `run folder: <dir>` — never trust a stale dir on disk.
RUNDIR=""
i=0
while [ "$i" -lt 120 ]; do
    i=$((i + 1))
    RUNDIR=$(sed -n 's/^run folder: //p' "$OUT" 2>/dev/null | head -1)
    [ -n "$RUNDIR" ] && break
    if ! kill -0 "$JPID" 2>/dev/null; then
        echo "keep-hive: journey exited before printing its run folder. Tail of $OUT:"; tail -50 "$OUT"; exit 1
    fi
    sleep 1
done
if [ -z "$RUNDIR" ]; then
    echo "keep-hive: never saw a run folder; killing"; kill -9 -"$JPID" 2>/dev/null; tail -50 "$OUT"; exit 1
fi
RUNID=$(basename "$RUNDIR")
LOG="$RUNDIR/$PATHARG/steps.log"
echo "keep-hive: new run=$RUNID watching $LOG"

# 2) Wait for leg 5a to pass IN THIS run's log, then SIGKILL before the finally-clean.
i=0
while [ "$i" -lt 1800 ]; do
    i=$((i + 1))
    if [ -f "$LOG" ] && grep -qF "$MARK" "$LOG" 2>/dev/null; then
        echo "keep-hive: leg 5a PASSED (run $RUNID) -> SIGKILL to skip clean"
        kill -9 -"$JPID" 2>/dev/null
        pkill -9 -f 'src/bin/journey.ts' 2>/dev/null
        sleep 2
        echo "keep-hive: KEPT run=$RUNID path=$PATHARG"
        grep -F "[install-and-enrol]" "$LOG" | tail -10
        exit 0
    fi
    if ! kill -0 "$JPID" 2>/dev/null; then
        echo "keep-hive: journey exited before the enrol marker (run $RUNID). Tail of $OUT:"; tail -60 "$OUT"; exit 1
    fi
    sleep 1
done
echo "keep-hive: timed out; killing"; kill -9 -"$JPID" 2>/dev/null; pkill -9 -f 'src/bin/journey.ts' 2>/dev/null; tail -60 "$OUT"; exit 1
