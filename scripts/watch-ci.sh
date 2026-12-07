#!/usr/bin/env bash
# After pushing BRANCH (default master): waits for the CI run of a commit and fails unless test and
# every e2e job (each leg's shards) succeeded, and on master deploy too, so "pushed" is never
# mistaken for "green" or "deployed". It polls rather than `gh run watch`, which can exit before
# the e2e jobs finish (#126). A run still queued after QUEUE_LIMIT seconds with none of its jobs
# started fails too: GitHub can leave a push's run queued with no jobs, uncancellable, for hours.
# It also reports a running run queued while the next job waits for a runner, deploy after the e2e
# legs included, so a run with a started job is still running (#174's retro).
# Usage: BRANCH=<branch> scripts/watch-ci.sh [sha]; without a sha it watches the tip of
# origin/BRANCH, which is the commit just pushed or the merge GitHub just made (a squash merge
# isn't local HEAD). scripts/watch-deploy.sh is this on master.
# QUEUE_LIMIT (default 600) and TIMEOUT (default 1800) are in seconds. With each e2e leg split into
# three jobs (#167), a whole run, deploy included, took 14 minutes on 2026-12-05; a runner can be
# 40% slower than another.
set -euo pipefail

cd "$(dirname "$0")/.."
BRANCH="${BRANCH:-master}"
if [ -n "${1:-}" ]; then
  SHA="$(git rev-parse "$1")"
else
  # ls-remote writes no ref, so it can't race a git fetch run beside it, as a fetch here did (#156).
  SHA="$(git ls-remote --exit-code origin "refs/heads/$BRANCH" | cut -f1)"
fi
# Only a master push deploys; CI skips deploy on every other branch.
if [[ "$BRANCH" == master ]]; then outcome="is not deployed"; else outcome="did not pass CI"; fi
QUEUE_LIMIT="${QUEUE_LIMIT:-600}"
TIMEOUT="${TIMEOUT:-1800}"
POLL="${POLL:-30}"
started="$(date +%s)"

# latest_run prints "id|status|conclusion|createdAt|startedAt" for the newest ci run of SHA on
# BRANCH, or nothing when there is none yet or GitHub didn't answer (both are retried). startedAt
# is the current attempt's start: a re-run keeps the run's createdAt but resets startedAt.
latest_run() {
  gh run list --workflow ci.yml --branch "$BRANCH" --commit "$SHA" --limit 1 \
    --json databaseId,status,conclusion,createdAt,startedAt \
    -q '.[0] | select(.) | "\(.databaseId)|\(.status)|\(.conclusion)|\(.createdAt)|\(.startedAt)"' 2>/dev/null || true
}

# started_jobs prints how many of run $id's jobs have left the queue, or nothing when GitHub didn't
# answer, which counts as started: the next poll asks again.
started_jobs() {
  gh run view "$id" --json jobs -q '[.jobs[] | select(.status != "queued")] | length' 2>/dev/null || true
}

while :; do
  now="$(date +%s)"
  if ((now - started > TIMEOUT)); then
    echo "No finished ci run for ${SHA:0:7} after ${TIMEOUT}s" >&2
    exit 1
  fi
  IFS="|" read -r id status conclusion created attempt_started <<<"$(latest_run)" || true
  if [[ -z "${id:-}" ]]; then
    sleep "$POLL"
    continue
  fi
  if [[ "$status" == completed ]]; then break; fi
  # Queued since the later of the two, so a re-run isn't timed from its first attempt.
  queued_since="$(date -d "$created" +%s)"
  attempt_since="$(date -d "${attempt_started:-$created}" +%s 2>/dev/null || echo 0)"
  ((attempt_since > queued_since)) && queued_since="$attempt_since"
  age=$((now - queued_since))
  if [[ "$status" == queued ]] && ((age > QUEUE_LIMIT)) && [[ "$(started_jobs)" == 0 ]]; then
    echo "ci run $id for ${SHA:0:7} has been queued for ${age}s without starting." >&2
    echo "It can't be cancelled; start a fresh run: gh workflow run ci.yml --ref $BRANCH" >&2
    exit 1
  fi
  sleep "$POLL"
done

jobs=""
for _ in 1 2 3 4 5; do
  jobs="$(gh run view "$id" --json jobs -q '.jobs[] | "\(.name) \(.conclusion)"' 2>/dev/null)" && break
  sleep "$POLL"
done
echo "ci run $id for ${SHA:0:7}: $conclusion"
echo "$jobs"
# failure_lines prints why a job failed: its log's test failures, assertion errors and error
# annotations, without the log's colour codes. gh run view --log refuses while any other job still
# runs, so it reads the job's log from the API (#88). An e2e leg names its tests better through
# scripts/ci-e2e-report.sh, which it points at.
failure_lines() {
  local job_id
  job_id="$(gh run view "$id" --json jobs -q ".jobs[] | select(.name == \"$1\") | .databaseId" 2>/dev/null)" || true
  [[ -n "$job_id" ]] || return 0
  gh api --allow-escape-sequences "repos/{owner}/{repo}/actions/jobs/$job_id/logs" 2>/dev/null |
    sed -E 's/\x1b\[[0-9;]*[A-Za-z]//g; s/^[0-9T:.Z-]+ //' |
    grep -E 'FAIL |AssertionError|Error:|##\[error\]' | head -n 20 >&2 || true
  if [[ "$1" == e2e* ]]; then echo "Its failing tests: scripts/ci-e2e-report.sh $id" >&2; fi
}
succeeded() {
  if ! grep -qx "$1 success" <<<"$jobs"; then
    echo "$1 did not succeed, so ${SHA:0:7} $outcome" >&2
    failure_lines "$1"
    exit 1
  fi
}
succeeded test
# One e2e job per SEMA_E2E_STRESS leg and shard (e2e-1of3, e2e-stress-resize-2of3; before #167 a
# leg was one job, e2e or e2e-stress-resize), matched by name rather than listed. A run without a
# plain e2e job or an e2e-stress one fails too. They come before deploy, which CI skips when one
# fails.
e2e="$(grep -oE '^e2e[^ ]*' <<<"$jobs" || true)"
if ! grep -qE '^e2e(-[0-9]+of[0-9]+)?$' <<<"$e2e"; then
  echo "no e2e leg ran, so ${SHA:0:7} $outcome" >&2
  exit 1
fi
if ! grep -qE '^e2e-stress-' <<<"$e2e"; then
  echo "no e2e-stress leg ran, so ${SHA:0:7} $outcome" >&2
  exit 1
fi
while read -r job; do succeeded "$job"; done <<<"$e2e"
if [[ "$BRANCH" == master ]]; then
  succeeded deploy
  echo "${SHA:0:7} is deployed."
else
  echo "${SHA:0:7} passed CI on $BRANCH."
fi
