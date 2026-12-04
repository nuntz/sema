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
# Each leg's counts are printed again at the end, so a reader of the output's tail sees every leg's
# result, not only the last one's (#156).
summary=()
log="$(mktemp)"
trap 'rm -f "$log"; if ((${#summary[@]})); then printf "== %s\n" "${summary[@]}"; fi' EXIT
for mode in resize animation; do
  echo "== SEMA_E2E_STRESS=$mode, $repeat runs each: ${specs[*]}"
  status=0
  SEMA_E2E_STRESS="$mode" bunx playwright test "${specs[@]}" --repeat-each="$repeat" --reporter=line | tee "$log" || status=$?
  counts="$(sed -E 's/\x1b\[[0-9;]*[A-Za-z]//g' "$log" | grep -E '^ +[0-9]+ (passed|failed|flaky|skipped|interrupted|did not run)' | sed -E 's/^ +//' | paste -sd ';' - | sed 's/;/, /g' || true)"
  summary+=("SEMA_E2E_STRESS=$mode: ${counts:-no result}")
  if ((status != 0)); then exit "$status"; fi
done
