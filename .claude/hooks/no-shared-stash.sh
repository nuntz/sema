#!/usr/bin/env bash
# PreToolUse hook (Bash): refuses a `git stash` that changes the stash while the repo has more than
# one worktree. Every worktree shares one stash list, so a `stash pop` takes whichever entry is on
# top, another worktree's included; in the #126 run three parallel implementers stashed.
# `git stash list` and `git stash show` only read, and pass.
set -euo pipefail

cmd="$(jq -r '.tool_input.command // empty')"
stash='(^|[;&|(]|[[:space:]])git([[:space:]]+-[cC][[:space:]]+[^[:space:]]+)*[[:space:]]+stash'
# Each `git [-C dir] stash [subcommand]` in the command, then those that change the stash.
uses="$(grep -Eo "$stash([[:space:]]+[^[:space:]]+)?" <<<"$cmd" || true)"
changes="$(grep -Ev "stash[[:space:]]+(list|show)([^[:alnum:]-]|$)" <<<"$uses" || true)"
[[ -n "$changes" ]] || exit 0

worktrees="$(git -C "${CLAUDE_PROJECT_DIR:-.}" worktree list --porcelain 2>/dev/null | grep -c '^worktree ' || true)"
if ((worktrees > 1)); then
  cat >&2 <<EOF
This repo has $worktrees worktrees, and they share one stash list, so a stash here can pop another
worktree's work. To run a test against the base code or with your fix reverted, use
scripts/load-compare.sh (patch: git diff -R <base> -- web/src) or scripts/expect-red.sh; both
revert their patch. To set work aside, commit it on your branch.
EOF
  exit 2
fi
