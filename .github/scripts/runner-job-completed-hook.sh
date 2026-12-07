#!/usr/bin/env bash
#
# GitHub Actions job-completed hook for the hive-laptop self-hosted runner. Wired via the runner's .env:
#   ACTIONS_RUNNER_HOOK_JOB_COMPLETED=/root/actions-runner/hooks/job-completed.sh
# The runner runs this after EVERY job, including a CANCELLED one (unlike a workflow step's `if: always()`, which
# GitHub skips on cancellation). Its job: make sure a cancelled Hosted journey run did not leave the staff hive stood
# down. It defers to `hosted-window.sh restore-if-needed`, which is a no-op unless the staff hive is actually down, so
# it is harmless after a clean run and for the non-Hosted paths.
#
# This is the installed copy's source of truth; it is installed to /root/actions-runner/hooks/job-completed.sh. It
# prefers the just-checked-out script in the job workspace (kept current with whatever ran) and falls back to the copy
# installed next to it.
set -uo pipefail

# The staff console URL comes from the staff marker (/etc/pragmatic/staff-placement line 2) inside hosted-window.sh
# unless STAFF_HIVE_URL is set; the staff placement id is never hard-coded here (the hive is re-placed after incidents).

workspace_script="${GITHUB_WORKSPACE:-}/.github/scripts/hosted-window.sh"
installed_script="$(dirname "$0")/hosted-window.sh"

if [ -n "${GITHUB_WORKSPACE:-}" ] && [ -f "$workspace_script" ]
then
    echo "[job-completed-hook] running restore-if-needed from workspace"
    exec bash "$workspace_script" restore-if-needed
elif [ -f "$installed_script" ]
then
    echo "[job-completed-hook] workspace script missing; running installed restore-if-needed"
    exec bash "$installed_script" restore-if-needed
else
    echo "[job-completed-hook] ERROR: hosted-window.sh not found in workspace or next to the hook; cannot run restore-if-needed" >&2
    exit 1
fi
