#!/usr/bin/env bash
# Brings up the durable local dev host from the sibling checkouts under PRAGMATIC_E2E_REPOS_DIR (default: the folder
# pragmatic-e2e sits in), each with `npm ci` done: pragmatic-platform-admin (the console), pragmatic-platform-edge and
# pragmatic-host-agent. It is the Hosted path of production on one machine (src/dev/dev-host.ts):
#   - operator (platform admin) panel  : http://127.0.0.1:7000    (loopback; infra target hosted)
#   - the platform edge's agent channel: http://127.0.0.1:7001, and its https front https://localhost:7003 (the host agent's channel)
#   - a local central-login issuer     : https://localhost:7004   (the platform's customer realm for this stack)
#   - the host agent, enrolled with a dev host code, reporting its capacity to the console
#   - the console's own Postgres       : 127.0.0.1:55433          (container pragmatic-dev-postgres)
# A hive is placed on this host the way a customer asks for one (a central-login token and the console's customer API
# start-enrolment at level hosted): `dev-up.sh --place <tenant>`. The stack is hermetic: its own central-login issuer
# (https://localhost:7004, a development CA the console trusts) and the local console; no platform host is contacted. The
# client dev-client needs an entitlement statement from the clients ledger first. There is no operator placement route
# and no local kind hive.
# Durable state: the Postgres volume pragmatic-dev-postgres-data and the data folder PRAGMATIC_DEV_DATA_ROOT (default
# ~/.pragmatic/dev-stack/data: keys, the database password and URL file, the operator password file), never a folder inside a
# repository. The host's own files (logs, pids, host state, the channel certificate) are in ~/.pragmatic/dev-stack/host.
# Run where the host agent runs (WSL or Linux: its state directory is a POSIX path). This script holds the host in the
# FOREGROUND; Ctrl-C stops the host agent, the edge and the console and removes the kind clusters it placed.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
E2E="$(cd "$HERE/../.." && pwd)"
REPOS="${PRAGMATIC_E2E_REPOS_DIR:-$(cd "$E2E/.." && pwd)}"
ADMIN="$REPOS/pragmatic-platform-admin"
for repo in "$ADMIN" "$REPOS/pragmatic-platform-edge" "$REPOS/pragmatic-host-agent"; do
	[ -d "$repo" ] || { echo "[dev-up] $repo is not checked out (set PRAGMATIC_E2E_REPOS_DIR to the folder of the sibling checkouts)" >&2; exit 1; }
done
DATA="${PRAGMATIC_DEV_DATA_ROOT:-$HOME/.pragmatic/dev-stack/data}"
mkdir -p "$DATA"
export PRAGMATIC_DEV_DATA_ROOT="$DATA"

# 1) The console's own Postgres (every record of the console lives in its database). One container, data on the named
#    volume pragmatic-dev-postgres-data, published on host loopback only; its password and the URL file live under
#    $DATA/postgres. The official postgres:17 base of pragmatic-postgres (one database needs no reconcile).
PG_DIR="$DATA/postgres"
mkdir -p "$PG_DIR"
[ -s "$PG_DIR/password" ] || head -c 32 /dev/urandom | base64 | tr -d '+/=\n' > "$PG_DIR/password"
if ! docker ps --format '{{.Names}}' | grep -qx pragmatic-dev-postgres; then
	docker rm -f pragmatic-dev-postgres >/dev/null 2>&1 || true
	docker run -d --name pragmatic-dev-postgres --restart unless-stopped \
		-p 127.0.0.1:55433:5432 \
		-e POSTGRES_USER=platform_admin -e POSTGRES_DB=platform_admin -e POSTGRES_PASSWORD_FILE=/run/secrets/password \
		-v "${PG_DIR}/password:/run/secrets/password:ro" \
		-v pragmatic-dev-postgres-data:/var/lib/postgresql/data \
		postgres:17.12-trixie >/dev/null
fi
until docker exec pragmatic-dev-postgres pg_isready --host=127.0.0.1 --quiet; do sleep 1; done
printf 'postgres://platform_admin:%s@127.0.0.1:55433/platform_admin\n' "$(cat "$PG_DIR/password")" > "$PG_DIR/platform-admin.url"
export PRAGMATIC_ADMIN_DATABASE_URL_FILE="$PG_DIR/platform-admin.url"
echo "[dev-up] postgres on 127.0.0.1:55433 (database platform_admin)"

# 2) A data folder from before the database: imported once (the JSON files stay as they are). Exit 3 = the database
#    already holds the records (imported earlier, or written by the console since): nothing to do.
if [ -f "$DATA/master.key" ] && { [ -d "$DATA/identity" ] || [ -f "$DATA/clients.json" ]; }; then
	(cd "$ADMIN" && npx tsx src/bin/pragmatic-admin-import.ts --data-root "$DATA") || [ $? -eq 3 ]
fi

# 3) The operator's password: a per-machine random one in an owner-only file, never in this script.
OP_PW="$DATA/operator-password"
[ -s "$OP_PW" ] || { umask 077; head -c 24 /dev/urandom | base64 | tr -d '+/=\n' > "$OP_PW"; }
export PRAGMATIC_DEV_OPERATOR_PASSWORD_FILE="$OP_PW"

# 4) The dev host: console + edge + channel TLS front + host agent, from source; waits for the host's first capacity
#    report; with --place <tenant> places a hive through the customer path. Holds until Ctrl-C.
echo "[dev-up] starting the dev host (operator http://127.0.0.1:7000, login admin@control-plane.test, password in $OP_PW)"
cd "$E2E"
exec npx tsx src/dev/dev-host.ts up "$@"
