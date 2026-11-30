#!/usr/bin/env bash
# Runs the e2e specs this change adds or edits, committed or not, REPEAT times (default 10) under
# each CI stress leg, so a race in a new spec fails here rather than on CI after a push (#116: two
# new specs passed make e2e and failed four pushes in a row).
# Usage: scripts/burn-in.sh; BASE (default origin/master) is what "adds or edits" is measured
# against. SEMA_E2E_PORT and SEMA_E2E_WORKERS pass through, as for make e2e.
set -euo pipefail

cd "$(dirname "$0")/.."
base="$(git merge-base "${BASE:-origin/master}" HEAD)"
repeat="${REPEAT:-10}"
mapfile -t specs < <(
  {
    git diff --name-only --diff-filter=AMR "$base" -- 'web/e2e/*.e2e.ts'
    git ls-files --others --exclude-standard -- 'web/e2e/*.e2e.ts'
  } | sort -u | sed 's|^web/||'
)
if [ "${#specs[@]}" -eq 0 ]; then
  echo "No e2e spec added or edited since ${base:0:7}."
  exit 0
fi

cd web
for mode in resize animation; do
  echo "== SEMA_E2E_STRESS=$mode, $repeat runs each: ${specs[*]}"
  SEMA_E2E_STRESS="$mode" bunx playwright test "${specs[@]}" --repeat-each="$repeat" --reporter=line
done
