#!/usr/bin/env bash
# The dev host runs in your dev-up terminal: Ctrl-C there stops the host agent, the edge and the console and removes the
# kind clusters the host placed. Durable state persists, so the next dev-up resumes the same deployment.
set -euo pipefail
echo "The dev host runs in your dev-up terminal (Ctrl-C there to stop it)."
echo "Left intact: the console Postgres (pragmatic-dev-postgres, volume pragmatic-dev-postgres-data) and durable data under ${PRAGMATIC_DEV_DATA_ROOT:-$HOME/.pragmatic/dev-stack/data}."
