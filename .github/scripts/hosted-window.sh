#!/usr/bin/env bash
#
# Stand down / restore the live Pragmatic STAFF Hosted hive so the scheduled journey's Hosted path can claim
# hive-laptop's one host-agent slot, then hand it back. Option B of the agent recipe
# `journey-hosted-slot-window-procedure`: stop the staff kind node and bump the host agent 1->2 slots for stand-down;
# start the node and drop back to 1 slot for restore (the staff cluster + its realm data are never destroyed). Runs ON
# hive-laptop (the self-hosted runner, WSL `hive`, root), where `docker` is the daemon that hosts the hives.
#
# The staff hive lost its cluster on 2026-12-05 after a hand `docker stop` during a test lane. So:
#   * The staff node is identified by stable markers, never by a hard-coded id: /etc/pragmatic/staff-placement (first
#     line = placement id, written when the staff hive is placed), else the production host agent's placement record whose
#     Tenant is pragmatic-001. Only THAT node is ever stopped (not every pragmatic-hosted-* node).
#   * Standing it down refuses unless PRAGMATIC_ALLOW_STAFF_HIVE_STANDDOWN=1 is set explicitly by the caller.
#   * `around -- <command>` is the one supported way to stand down: it restores on EXIT (any exit, Ctrl-C, SIGTERM; only
#     SIGKILL escapes it, which the runner's job-completed hook backstops with `restore-if-needed`) and verifies the staff
#     node is Running afterwards.
#
# Usage: hosted-window.sh {around -- <command...>|stand-down|restore|restore-if-needed|verify|staff-node}
#   around             stand down, run the command, ALWAYS restore + verify; exits with the command's status, or 1 when
#                      the restore failed (the staff hive is still down: page the owner).
#   stand-down         stand down only (needs the override; prefer `around`). Restore with `restore`.
#   restore            start the staff node, host agent back to 1 slot, verify.
#   restore-if-needed  restore only when the staff node is not running or the host agent is not at 1 slot (the hook).
#   verify             exit 0 only when the staff node is Running, the host agent is at 1 slot and (with STAFF_HIVE_URL)
#                      the staff sign-in answers 200.
#   staff-node         print the staff node's container name (empty when no staff hive is known).
# Marker file format: line 1 the staff placement id, line 2 (optional) the staff console host name.
# Env: STAFF_HIVE_URL adds the end-to-end 200 check to restore/verify; it defaults to https://<marker line 2>/.
set -euo pipefail

readonly Agent="${PRAGMATIC_HOST_AGENT_CONTAINER:-pragmatic-host-agent}"
readonly StateDir="${PRAGMATIC_HOSTED_WINDOW_STATE_DIR:-/var/lib/pragmatic-hosted-window}"
readonly DockerSock="${PRAGMATIC_DOCKER_SOCK:-/var/run/docker.sock}"
readonly StateFile="$StateDir/stood-down-node"
readonly StaffMarker="${PRAGMATIC_STAFF_PLACEMENT_FILE:-/etc/pragmatic/staff-placement}"
readonly HostAgentPlacements="${PRAGMATIC_STAFF_HOST_AGENT_PLACEMENTS:-/var/lib/pragmatic-host-agent/placements}"
readonly StaffTenant=pragmatic-001
readonly NodePrefix=pragmatic-hosted-
readonly NodeSuffix=-control-plane
readonly OverrideVar=PRAGMATIC_ALLOW_STAFF_HIVE_STANDDOWN
readonly PlacementPattern='^pl-[a-z0-9]+$'

Log()
{
    echo "[hosted-window] $*"
}

# The staff placement id: the marker file's first line, else the live host-agent record of the staff tenant.
StaffPlacement()
{
    local id=""
    if [ -r "$StaffMarker" ]
    then
        id="$(head -n1 "$StaffMarker" | tr -d '[:space:]')"
    fi
    if ! [[ "$id" =~ $PlacementPattern ]]
    then
        id=""
        local f
        for f in "$HostAgentPlacements"/pl-*.json
        do
            [ -r "$f" ] || continue
            if grep -Eq "\"Tenant\"[[:space:]]*:[[:space:]]*\"$StaffTenant\"" "$f" && ! grep -Eq '"Step"[[:space:]]*:[[:space:]]*"removed"' "$f"
            then
                id="$(basename "$f" .json)"
                break
            fi
        done
    fi
    echo "$id"
}

# The staff console URL: STAFF_HIVE_URL, else https://<marker line 2>/, else empty (no public check).
StaffUrl()
{
    if [ -n "${STAFF_HIVE_URL:-}" ]
    then
        echo "$STAFF_HIVE_URL"
        return 0
    fi
    local host=""
    [ -r "$StaffMarker" ] && host="$(sed -n 2p "$StaffMarker" | tr -d '[:space:]')"
    if [[ "$host" =~ ^[a-z0-9.-]+$ ]]
    then
        echo "https://${host}/"
    fi
}

StaffNode()
{
    local id
    id="$(StaffPlacement)"
    [ -n "$id" ] && echo "${NodePrefix}${id}${NodeSuffix}" || true
}

NodeRunning()
{
    [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null || echo missing)" = "true" ]
}

CurrentSlots()
{
    docker inspect "$Agent" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null \
        | sed -n 's/^PRAGMATIC_HOST_HIVE_SLOTS=//p'
}

# The host agent reads PRAGMATIC_HOST_HIVE_SLOTS only at container start, and the setup script's idempotency ignores a
# slot change, so changing the count means recreating the container. Mirror the live config (image, the other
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
    sockGid=$(stat -c %g "$DockerSock")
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
    # The old container is SIGKILLed without releasing agent.lock; the new one waits StateLock.StaleMs (90 s) to take
    # over. Wait for it to be running (the lock takeover continues inside).
    local i
    for i in $(seq 1 30)
    do
        if NodeRunning "$Agent"
        then
            Log "$Agent is running"
            return 0
        fi
        sleep 2
    done
    Log "ERROR: $Agent did not reach running state"
    return 1
}

StandDown()
{
    if [ "${!OverrideVar:-}" != "1" ]
    then
        Log "REFUSED: standing down the staff hive needs ${OverrideVar}=1 (owner-approved window only; prefer 'around')"
        return 3
    fi
    local node
    node="$(StaffNode)"
    if [ -z "$node" ]
    then
        Log "REFUSED: no staff placement known (${StaffMarker} missing and no ${StaffTenant} host-agent record)"
        return 3
    fi
    if ! docker inspect "$node" >/dev/null 2>&1
    then
        Log "REFUSED: staff node ${node} does not exist; the staff hive is not healthy, do not take its slot"
        return 3
    fi
    mkdir -p "$StateDir"
    echo "$node" > "$StateFile"
    if NodeRunning "$node"
    then
        Log "stopping staff node ${node} (kept, never deleted)"
        docker stop "$node" >/dev/null
    else
        Log "staff node ${node} already stopped"
    fi
    RecreateAgent 2
    Log "stand-down complete; a free slot is available for the journey"
}

# Verifies the staff hive is back: node Running, host agent at 1 slot, optional public 200.
Verify()
{
    local node ok=1
    node="$(StaffNode)"
    if [ -z "$node" ]
    then
        Log "ERROR: no staff placement known; cannot verify"
        return 1
    fi
    local i
    for i in $(seq 1 15)
    do
        NodeRunning "$node" && break
        sleep 2
    done
    if NodeRunning "$node"
    then
        Log "staff node ${node} is Running"
    else
        Log "ERROR: staff node ${node} is NOT running"
        ok=0
    fi
    local slots
    slots=$(CurrentSlots)
    if [ "$slots" != "1" ]
    then
        Log "ERROR: host agent SLOTS=${slots:-?} (expected 1)"
        ok=0
    fi
    local url
    url="$(StaffUrl)"
    if [ -n "$url" ]
    then
        Log "checking the staff console at ${url} (allowing ~2 min for lock takeover + node boot)"
        local code=000
        for i in $(seq 1 12)
        do
            code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$url" || echo 000)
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
    fi
    [ "$ok" = "1" ]
}

Restore()
{
    Log "restore: starting the staff node and returning the host agent to 1 slot"
    local node=""
    [ -f "$StateFile" ] && node="$(head -n1 "$StateFile")"
    [ -n "$node" ] || node="$(StaffNode)"
    if [ -n "$node" ] && docker inspect "$node" >/dev/null 2>&1
    then
        NodeRunning "$node" || { Log "starting ${node}"; docker start "$node" >/dev/null || Log "WARN: could not start ${node}"; }
    else
        Log "WARN: staff node '${node}' does not exist"
    fi
    if [ "$(CurrentSlots)" != "1" ]
    then
        RecreateAgent 1 || Log "WARN: host agent recreate failed"
    fi
    if Verify
    then
        rm -f "$StateFile"
        Log "restore complete and verified"
        return 0
    fi
    Log "RESTORE VERIFICATION FAILED: the staff hive is still down"
    return 1
}

# Safety net for a CANCELLED or killed run: restores only when the staff hive is actually stood down (its node exists
# but is not running, or the host agent is not at 1 slot), so it is a no-op after a clean run and for other paths.
RestoreIfNeeded()
{
    local node needsRestore=0
    node="$(StaffNode)"
    if [ -n "$node" ] && docker inspect "$node" >/dev/null 2>&1 && ! NodeRunning "$node"
    then
        needsRestore=1
    fi
    local slots
    slots=$(CurrentSlots)
    if [ -n "$slots" ] && [ "$slots" != "1" ]
    then
        needsRestore=1
    fi
    [ -f "$StateFile" ] && needsRestore=1
    if [ "$needsRestore" = "0" ]
    then
        Log "restore-if-needed: staff hive not stood down - nothing to do"
        return 0
    fi
    Log "restore-if-needed: staff hive is stood down (node ${node:-?}, SLOTS=${slots:-?}) - restoring"
    Restore
}

# The EXIT trap of `around`: always restore; a failed restore turns the exit status into 1.
AroundExit()
{
    local rc=$?
    trap - EXIT INT TERM
    if ! Restore
    then
        Log "the staff hive was NOT restored (command status ${rc})"
        exit 1
    fi
    exit "$rc"
}

Around()
{
    [ "${1:-}" = "--" ] && shift
    [ "$#" -gt 0 ] || { echo "usage: $0 around -- <command...>"; return 2; }
    trap AroundExit EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    StandDown
    local rc=0
    # The command never inherits the override: the journey itself must not be able to stop or delete the staff hive.
    env -u "$OverrideVar" "$@" || rc=$?
    Log "command finished with status ${rc}"
    exit "$rc"
}

case "${1:-}" in
    around) shift; Around "$@" ;;
    stand-down) StandDown ;;
    restore) Restore ;;
    restore-if-needed) RestoreIfNeeded ;;
    verify) Verify ;;
    staff-node) StaffNode ;;
    *) echo "usage: $0 {around -- <command...>|stand-down|restore|restore-if-needed|verify|staff-node}"; exit 2 ;;
esac
