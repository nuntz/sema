#!/usr/bin/env bash
# Tests scripts/watch-ci.sh's verdicts against made-up runs: a stand-in gh, first on PATH, answers
# with a finished run whose jobs are $JOBS, or with the run states $RUNS lists, one per poll (the
# last repeats), and $STARTED jobs started. watch-ci.sh decides whether a push counts as green or
# deployed by the job names .github/workflows/ci.yml gives, so the first case reads the e2e job
# names from ci.yml's matrix: renaming a job there without watch-ci.sh fails here, rather than
# failing every green push (#167). make check runs it.
set -euo pipefail

cd "$(dirname "$0")/.."
stand_in="$(mktemp -d)"
trap 'rm -rf "$stand_in"' EXIT
cat >"$stand_in/gh" <<'EOF'
#!/usr/bin/env bash
case "$1 $2" in
  "run list")
    polls="$(dirname "$0")/polls"
    echo x >>"$polls"
    runs="${RUNS:-1|completed|success|2026-12-05T00:00:00Z|2026-12-05T00:00:00Z}"
    count="$(wc -l <"$polls")"
    sed -n "$((count < $(wc -l <<<"$runs") ? count : $(wc -l <<<"$runs")))p" <<<"$runs"
    ;;
  "run view")
    if [[ "$*" == *'"queued"'* ]]; then echo "${STARTED:-0}"; elif [[ "$*" != *databaseId* ]]; then printf '%s\n' "$JOBS"; fi
    ;;
esac
EOF
chmod +x "$stand_in/gh"

# The e2e job names CI runs, built as ci.yml's name expression builds them, one per line.
cat >"$stand_in/ci-e2e-jobs.ts" <<'TS'
const ci = Bun.YAML.parse(await Bun.file(".github/workflows/ci.yml").text());
const { name, strategy } = ci.jobs.e2e;
const { stress, shard, shards } = strategy.matrix;
const expected =
  "e2e${{ matrix.stress && format('-stress-{0}', matrix.stress) || '' }}-${{ matrix.shard }}of${{ matrix.shards }}";
if (name !== expected || shards.length !== 1)
  throw new Error(
    `ci.yml's e2e job name or matrix changed; make scripts/test-watch-ci.sh build the names it gives: ${name}`,
  );
for (const s of stress)
  for (const i of shard) console.log(`e2e${s ? `-stress-${s}` : ""}-${i}of${shards[0]}`);
TS

# run_jobs prints a run's job lines: test, every job named on stdin with its conclusion (failure for
# the one named in $1), then deploy with conclusion $2.
run_jobs() {
  echo "test success"
  while read -r job; do
    if [[ "$job" == "$1" ]]; then echo "$job failure"; else echo "$job success"; fi
  done
  echo "deploy $2"
}

failed=0
# check runs watch-ci.sh on the jobs in $3 and fails the test unless it exits with $2 and, when $4
# is given, prints it.
check() {
  local out code=0
  rm -f "$stand_in/polls"
  out="$(PATH="$stand_in:$PATH" JOBS="$3" POLL=0 TIMEOUT=10 bash scripts/watch-ci.sh HEAD 2>&1)" || code=$?
  if [[ "$code" == "$2" && "$out" == *"${4:-}"* ]]; then
    echo "ok   $1"
  else
    echo "FAIL $1: watch-ci.sh exited $code, wanted $2${4:+ and \"$4\"}" >&2
    while IFS= read -r line; do echo "     $line"; done <<<"$out" >&2
    failed=1
  fi
}

sharded="$(bun "$stand_in/ci-e2e-jobs.ts")"
unsharded="$(printf '%s\n' e2e e2e-stress-resize e2e-stress-animation)"
check "every job of ci.yml's matrix green" 0 "$(run_jobs none success <<<"$sharded")"
check "one stress shard failed" 1 "$(run_jobs "$(grep -m1 stress <<<"$sharded")" skipped <<<"$sharded")"
check "one plain shard failed" 1 "$(run_jobs "$(head -1 <<<"$sharded")" skipped <<<"$sharded")"
check "unsharded jobs, from before #167, green" 0 "$(run_jobs none success <<<"$unsharded")"
check "an unsharded stress leg failed" 1 "$(run_jobs e2e-stress-resize skipped <<<"$unsharded")"
check "no stress job" 1 "$(run_jobs none success <<<"$(grep -v stress <<<"$sharded")")"
check "no plain e2e job" 1 "$(run_jobs none success <<<"$(grep stress <<<"$sharded")")"
check "no e2e job" 1 "$(run_jobs none success </dev/null)"
check "deploy failed" 1 "$(run_jobs none failure <<<"$sharded")"
# GitHub reports a run queued while its next job waits for a runner, deploy after the e2e legs
# included; only a run none of whose jobs has started is stuck.
queued="1|queued||2026-12-05T00:00:00Z|2026-12-05T00:00:00Z"
finished="1|completed|success|2026-12-05T00:00:00Z|2026-12-05T00:00:00Z"
RUNS="$queued"$'\n'"$finished" STARTED=11 \
  check "queued past the limit between jobs, then green" 0 "$(run_jobs none success <<<"$sharded")"
RUNS="$queued" STARTED=0 \
  check "queued past the limit with no job started" 1 "$(run_jobs none success <<<"$sharded")" "without starting"
exit "$failed"
