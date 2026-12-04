#!/usr/bin/env bash
# Fails on any file over 1 MiB that Git tracks or would add (untracked and not ignored), so a build
# output such as the `api` binary a root-level `go build ./cmd/api` writes never reaches a commit:
# #156's review-fix branch committed a 46MB one and had to rewrite its history to drop it.
# The largest file meant to be tracked is under 400KB.
set -euo pipefail

cd "$(dirname "$0")/.."
large=()
while IFS= read -r -d '' path; do
  if [[ -f "$path" ]] && (($(stat -c %s "$path") > 1048576)); then large+=("$path"); fi
done < <(git ls-files -z --cached --others --exclude-standard)
if ((${#large[@]})); then
  echo "Files over 1 MiB (a build output? delete it, or ignore it in .gitignore):" >&2
  printf '  %s\n' "${large[@]}" >&2
  exit 1
fi
