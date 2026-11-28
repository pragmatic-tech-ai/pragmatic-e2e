#!/bin/sh
# Runs engine-intents.mjs against the customer cluster's engine console, reading the Owner's initial sign-in and the
# engine's development CA from the cluster. The password goes to a 0600 file and is removed; it is never printed.
# Usage: sh engine-intents.sh <console-origin> <list|reject> [<environment>]
set -u
CTX=kind-pragmatic-customer
K="kubectl --context $CTX -n pragmatic-system"
ORIGIN="${1:?usage: engine-intents.sh <console-origin> <list|reject> [env]}"
CMD="${2:?list|reject}"
ENVNAME="${3:-}"
umask 077
EMAIL=$($K get secret pragmatic-owner-initial -o jsonpath='{.data.email}' | base64 -d)
$K get secret pragmatic-owner-initial -o jsonpath='{.data.password}' | base64 -d > /tmp/owner.pw
$K get secret pragmatic-tls-dev-ca -o jsonpath='{.data.ca\.crt}' | base64 -d > /tmp/engine-dev-ca.crt
echo "owner: $EMAIL  console: $ORIGIN  command: $CMD $ENVNAME"
NODE_EXTRA_CA_CERTS=/tmp/engine-dev-ca.crt OWNER_PASSWORD_FILE=/tmp/owner.pw node engine-intents.mjs "$ORIGIN" "$EMAIL" "$CMD" "$ENVNAME"
rc=$?
rm -f /tmp/owner.pw
exit $rc
