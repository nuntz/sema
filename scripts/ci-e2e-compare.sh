#!/usr/bin/env bash
# Compares two CI runs' e2e legs from their Playwright JSON reports, to tell a slower suite from a
# slower runner (#167). Per leg, with its shards added together, it prints the test count, the
# summed test time, the runner speed and the specs whose test time grew most. The runner speed is
# the median, over the tests both runs ran for at least 0.3s in the base run, of each test's
# duration in the run over its duration in the base run: 1.30 means the run's runner was 30% slower
# on the same tests. Job minutes mix all three; one runner can be 40% slower than another on the
# same code.
# Usage: scripts/ci-e2e-compare.sh <base-run-id> <run-id> [specs per leg, default 5]
# Exit codes: 0 after printing, 2 for a usage error or a run with no reports (one from before the
# reports were uploaded, or still in progress).
set -euo pipefail

cd "$(dirname "$0")/.."
if [[ $# -lt 2 || $# -gt 3 ]]; then
  sed -n '2,11p' "$0" >&2
  exit 2
fi
specs="${3:-5}"

dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT

# tests downloads run $1's reports into $dir/$1 and prints one JSON object per test: its leg (e2e,
# e2e-stress-resize, ...), file, title path, the duration of its last result, which counted, and
# the sum of all its results, retries included. A re-run's later attempt of a job replaces the
# report of its earlier one.
tests() {
  mkdir "$dir/$1"
  if ! gh run download "$1" --pattern 'playwright-report*' --dir "$dir/$1" >/dev/null; then
    echo "ci-e2e-compare: no Playwright reports in run $1" >&2
    exit 2
  fi
  local name job attempt
  declare -A latest=() latest_attempt=()
  for report in "$dir/$1"/*/*.json; do
    name="$(basename "$(dirname "$report")")"
    job="${name%-attempt-*}"
    attempt="${name##*-attempt-}"
    if [[ -z "${latest_attempt[$job]:-}" ]] || ((attempt > latest_attempt[$job])); then
      latest[$job]="$report"
      latest_attempt[$job]="$attempt"
    fi
  done
  if [[ ${#latest[@]} -eq 0 ]]; then
    echo "ci-e2e-compare: no Playwright reports in run $1" >&2
    exit 2
  fi
  for job in "${!latest[@]}"; do
    # playwright-report-stress-animation-2of3 is the e2e-stress-animation leg; before #167 a leg
    # was one job, without the shard.
    local leg="${job#playwright-report}"
    leg="e2e$(sed -E 's/-[0-9]+of[0-9]+$//' <<<"$leg")"
    jq -c --arg leg "$leg" '
      def specs(path): (.specs[]? | . as $spec | .tests[] | select(.results | length > 0) | {
          leg: $leg,
          file: $spec.file,
          title: (path + [$spec.title] | join(" › ")),
          last: .results[-1].duration,
          sum: ([.results[].duration] | add)
        }),
        (.suites[]? | specs(path + [.title]));
      .suites[] | specs([])
    ' "${latest[$job]}"
  done
}

tests "$1" >"$dir/base.jsonl"
tests "$2" >"$dir/run.jsonl"

jq -n -r --slurpfile base "$dir/base.jsonl" --slurpfile run "$dir/run.jsonl" --argjson specs "$specs" '
  def legs: group_by(.leg) | map({key: .[0].leg, value: .}) | from_entries;
  def seconds: . / 1000 | round;
  def files: group_by(.file) | map({key: .[0].file, value: {n: length, s: (map(.sum) | add)}}) | from_entries;
  ($base | legs) as $b | ($run | legs) as $r
  | ($r | keys[]) as $leg
  | ($b[$leg] // []) as $bt | $r[$leg] as $rt
  | ($bt | map({key: "\(.file) › \(.title)", value: .}) | from_entries) as $before
  | [$rt[] | $before["\(.file) › \(.title)"] as $then
      | select($then != null and $then.last >= 300) | .last / $then.last] | sort as $ratios
  | ($bt | files) as $bf | ($rt | files) as $rf
  | "== \($leg)",
    "tests \($bt | length) -> \($rt | length)   test time \($bt | map(.sum) | add // 0 | seconds)s -> \($rt | map(.sum) | add | seconds)s",
    (if ($ratios | length) == 0 then "runner speed: no tests in common"
     else "runner speed \($ratios[($ratios | length) / 2 | floor] * 100 | round / 100) over \($ratios | length) shared tests (1.00: as fast as the base run)" end),
    "specs whose test time grew most:",
    ($rf | to_entries
      | map(.key as $f | .value + {file: $f, n0: ($bf[$f].n // 0), s0: ($bf[$f].s // 0)})
      | sort_by(-(.s - .s0))[:$specs][]
      | ((.s - .s0 | seconds) + 0) as $grew
      | "  \(if $grew >= 0 then "+" else "" end)\($grew)s  \(.file)  \(.n0) -> \(.n) tests  \(.s0 | seconds)s -> \(.s | seconds)s"),
    ""
'
