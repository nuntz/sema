#!/usr/bin/env bash
# Lints the two go.mod files for pins that compile and pass every test yet drift apart:
# - go.mod and infra/go.mod name the same toolchain, so the Pulumi program never builds with an
#   older Go than the Lambdas (RUNBOOK.md, Deploy by hand).
# - Within each go.mod, the go.opentelemetry.io/otel modules of one major version share one
#   version: OTel-Go releases its stable (v1) modules in lockstep, and its experimental (v0) ones
#   likewise. #174 lifted infra's OTel SDK to 1.47.0 but left the exporters the Pulumi SDK pins at
#   1.45.0, and nothing failed. Modules outside go.opentelemetry.io/otel (contrib's otelhttp,
#   collector, auto) release on their own cadence and call only the stable API, so they're exempt.
set -euo pipefail

cd "$(dirname "$0")/.."
status=0

root="$(awk '$1 == "toolchain" { print $2 }' go.mod)"
infra="$(awk '$1 == "toolchain" { print $2 }' infra/go.mod)"
if [[ "$root" != "$infra" ]]; then
  echo "go.mod names toolchain $root but infra/go.mod names $infra: bump them together" >&2
  status=1
fi

for mod in go.mod infra/go.mod; do
  # One line per major version whose otel modules disagree, listing each module@version.
  skew="$(awk '
    /^[a-z]+ \($/ { block = $1; next }
    /^\)$/ { block = ""; next }
    {
      if ($1 == "require") { m = $2; v = $3 } else if (block == "require") { m = $1; v = $2 } else next
      if (m !~ /^go\.opentelemetry\.io\/otel(\/|$)/) next
      split(v, part, ".")
      major = part[1]
      listed[major] = listed[major] " " m "@" v
      if (!((major, v) in seen)) { seen[major, v] = 1; versions[major]++ }
    }
    END { for (major in versions) if (versions[major] > 1) print major ":" listed[major] }
  ' "$mod")"
  if [[ -n "$skew" ]]; then
    echo "$mod pins go.opentelemetry.io/otel modules of one major version at different versions; move them to one release:" >&2
    echo "$skew" >&2
    status=1
  fi
done

if [[ "$status" == 0 ]]; then
  echo "Go module pins agree."
fi
exit "$status"
