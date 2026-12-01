#!/usr/bin/env bash
# Checks the running dev host (dev-up.sh) through the operator API, the routes the operator panel uses: the host the host
# agent enrolled, its last capacity report and its free slots. It seeds nothing: tenants, clients and hives are not
# created by an operator; a hive is placed through the customer path (`dev-up.sh --place <tenant>`).
# Writes the connection details to ~/.pragmatic/dev-stack/dev-info.txt (outside every repository); the operator password
# stays in its owner-only file and is never printed.
set -euo pipefail
OP='http://127.0.0.1:7000'
DATA="${PRAGMATIC_DEV_DATA_ROOT:-$HOME/.pragmatic/dev-stack/data}"
PW_FILE="${PRAGMATIC_DEV_OPERATOR_PASSWORD_FILE:-$DATA/operator-password}"
JAR="$(mktemp)"
mkdir -p "$HOME/.pragmatic/dev-stack"
INFO="$HOME/.pragmatic/dev-stack/dev-info.txt"

echo "[seed] operator login"
printf '{"email":"admin@control-plane.test","password":"%s"}' "$(cat "$PW_FILE")" > "$JAR.body"
curl -fsS -c "$JAR" -X POST "$OP/api/login" -H 'Content-Type: application/json' --data-binary "@$JAR.body" >/dev/null
rm -f "$JAR.body"

echo "[seed] hosts"
HOSTS="$(curl -fsS -b "$JAR" "$OP/api/hosts")"
rm -f "$JAR"
SUMMARY="$(printf '%s' "$HOSTS" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const rows=JSON.parse(s);process.stdout.write(rows.length===0?"no host enrolled yet":rows.map(h=>h.machine+": last report "+(h.lastReportAt??"none")+", free slots "+h.freeSlots).join("; "))})')"
{
	echo "Pragmatic local dev host"
	echo "  Platform admin panel : http://127.0.0.1:7000   (operator: admin@control-plane.test; password in $PW_FILE)"
	echo "  Hosts                : $SUMMARY"
	echo "  Place a hive         : dev-up.sh --place <tenant>  (the customer API with a local central-login token, start-enrolment, level hosted)"
} > "$INFO"
echo "[seed] done -> $INFO"
cat "$INFO"
