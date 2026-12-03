#!/usr/bin/env bash
#
# Stand down / restore the live staff Hosted hive so the scheduled journey's Hosted path can claim hive-laptop's one
# host-agent slot, then hand it back. Option B from the agent recipe `journey-hosted-slot-window-procedure`: stop the
# staff kind node and bump the host agent 1->2 slots for stand-down; start the node and drop back to 1 slot for restore
# (the staff cluster + identity are never destroyed). This runs ON the hive-laptop self-hosted runner, where `docker`
# is the same daemon that hosts the hives, so no SSH is involved.
#
# Usage: hosted-window.sh {stand-down|restore}
#
# Restore is the safety-critical half: the scheduled run calls it with `if: always()` and the workflow is allowed to go
# red only here, so a failed restore (staff still down) pages the owner. Set STAFF_HIVE_URL to the staff hive's public
# sign-in URL to add an end-to-end 200 check to restore.
set -euo pipefail

Agent=pragmatic-host-agent
StateFile=/tmp/journey-window-staff-nodes.txt
HostedNodePrefix=pragmatic-hosted-

Log()
{
    echo "[hosted-window] $*"
}

# The host agent reads PRAGMATIC_HOST_HIVE_SLOTS only at container start, and the setup script's idempotency ignores a
# slot change, so changing the count means recreating the container. Mirror the live config (image digest, the other
# PRAGMATIC_HOST_* env, the three binds, host network, docker.sock group) and change only the slot count.
RecreateAgent()
{
    local slots="$1"
    if ! docker inspect "$Agent" >/dev/null 2>&1
    then
        Log "ERROR: $Agent container not found; cannot recreate"
        return 1
    fi
    local imageId sockGid
    imageId=$(docker inspect "$Agent" --format '{{.Image}}')
    sockGid=$(stat -c %g /var/run/docker.sock)
    local envs=()
    mapfile -t envs < <(docker inspect "$Agent" --format '{{range .Config.Env}}{{println .}}{{end}}' \
        | grep '^PRAGMATIC_HOST_' | grep -v '^PRAGMATIC_HOST_HIVE_SLOTS=')
    local args=()
    local e
    for e in "${envs[@]}"
    do
        args+=( -e "$e" )
    done
    Log "recreating $Agent at SLOTS=$slots (image ${imageId}, docker.sock gid ${sockGid})"
    docker rm -f "$Agent" >/dev/null
    docker run -d --name "$Agent" \
        --network host \
        --restart unless-stopped \
        --group-add "$sockGid" \
        -v /var/run/docker.sock:/var/run/docker.sock \
        -v /var/lib/pragmatic-host-agent:/var/lib/pragmatic-host-agent \
        -v /etc/pragmatic-host-agent:/etc/pragmatic-host-agent:ro \
        "${args[@]}" \
        -e "PRAGMATIC_HOST_HIVE_SLOTS=${slots}" \
        "$imageId" >/dev/null
    # The old container is SIGKILLed without releasing agent.lock; the new one waits StateLock.StaleMs (90s) to take
    # over. Wait for it to be running (the lock takeover continues inside).
    local i
    for i in $(seq 1 30)
    do
        if [ "$(docker inspect -f '{{.State.Running}}' "$Agent" 2>/dev/null || echo false)" = "true" ]
        then
            Log "$Agent is running"
            return 0
        fi
        sleep 2
    done
    Log "ERROR: $Agent did not reach running state"
    return 1
}

CurrentSlots()
{
    docker inspect "$Agent" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null \
        | sed -n 's/^PRAGMATIC_HOST_HIVE_SLOTS=//p'
}

StandDown()
{
    Log "stand-down: capturing running staff hosted nodes to ${StateFile}"
    docker ps --filter "name=${HostedNodePrefix}" --filter status=running --format '{{.Names}}' > "$StateFile" || true
    if [ -s "$StateFile" ]
    then
        Log "staff nodes to stop: $(tr '\n' ' ' < "$StateFile")"
        local n
        while read -r n
        do
            [ -z "$n" ] && continue
            Log "stopping $n"
            docker stop "$n" >/dev/null
        done < "$StateFile"
    else
        Log "no running staff hosted nodes found (nothing to stop)"
    fi
    RecreateAgent 2
    Log "stand-down complete; a free slot is available for the journey"
}

Restore()
{
    Log "restore: starting staff node(s) and returning the host agent to 1 slot"
    local nodes=()
    if [ -f "$StateFile" ]
    then
        mapfile -t nodes < "$StateFile"
    fi
    if [ "${#nodes[@]}" -eq 0 ]
    then
        Log "no captured state; discovering stopped staff hosted nodes"
        mapfile -t nodes < <(docker ps -a --filter "name=${HostedNodePrefix}" --filter status=exited --format '{{.Names}}')
    fi
    local n
    for n in "${nodes[@]}"
    do
        [ -z "$n" ] && continue
        if docker inspect "$n" >/dev/null 2>&1
        then
            Log "starting $n"
            docker start "$n" >/dev/null || Log "WARN: could not start $n"
        else
            Log "WARN: captured node $n no longer exists"
        fi
    done
    RecreateAgent 1
    rm -f "$StateFile" || true

    local ok=1
    local m
    for m in "${nodes[@]}"
    do
        [ -z "$m" ] && continue
        if [ "$(docker inspect -f '{{.State.Running}}' "$m" 2>/dev/null || echo missing)" != "true" ]
        then
            Log "ERROR: staff node $m is not running after restore"
            ok=0
        fi
    done
    local slots
    slots=$(CurrentSlots)
    if [ "$slots" != "1" ]
    then
        Log "ERROR: host agent SLOTS=${slots} after restore (expected 1)"
        ok=0
    fi
    if [ -n "${STAFF_HIVE_URL:-}" ]
    then
        Log "checking staff sign-in at ${STAFF_HIVE_URL} (allowing ~90s for lock takeover + node boot)"
        local code=000
        local i
        for i in $(seq 1 12)
        do
            code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$STAFF_HIVE_URL" || echo 000)
            [ "$code" = "200" ] && break
            sleep 10
        done
        if [ "$code" = "200" ]
        then
            Log "staff sign-in is UP (${code})"
        else
            Log "ERROR: staff sign-in did not return 200 (last ${code})"
            ok=0
        fi
    else
        Log "STAFF_HIVE_URL not set; verified host-agent slot + node start only (no public sign-in check)"
    fi
    if [ "$ok" != "1" ]
    then
        Log "RESTORE VERIFICATION FAILED"
        return 1
    fi
    Log "restore complete and verified"
}

# Safety net for a CANCELLED run: the in-workflow Restore step runs with `if: always()`, which GitHub skips on
# cancellation, so a cancelled Hosted run would leave the staff hive stood down. The runner's job-completed hook calls
# this after every job (cancelled or not); it restores only when the staff hive is actually down — an exited staff node
# or a host agent not at 1 slot — so it is a no-op after a clean run and for the non-Hosted paths that never touch staff.
RestoreIfNeeded()
{
    local needsRestore=0
    if docker ps -a --filter "name=${HostedNodePrefix}" --filter status=exited --format '{{.Names}}' | grep -q .
    then
        needsRestore=1
    fi
    local slots
    slots=$(CurrentSlots)
    if [ -n "$slots" ] && [ "$slots" != "1" ]
    then
        needsRestore=1
    fi
    if [ "$needsRestore" = "0" ]
    then
        Log "restore-if-needed: staff hive healthy (node up, 1 slot) — nothing to do"
        return 0
    fi
    Log "restore-if-needed: staff hive needs restore (exited node and/or SLOTS=${slots:-?}) — restoring"
    Restore
}

case "${1:-}" in
    stand-down) StandDown ;;
    restore) Restore ;;
    restore-if-needed) RestoreIfNeeded ;;
    *) echo "usage: $0 {stand-down|restore|restore-if-needed}"; exit 2 ;;
esac
