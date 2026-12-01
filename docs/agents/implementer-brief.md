# Implementer brief

The brief an `/implement-spec` run hands each implementer subagent. The orchestrator's prompt adds the ticket number, the worktree (`../sema-wt/<n>`, on branch `ticket/<n>`), the integration branch, and the agent's own `SEMA_E2E_PORT` and `SEMA_E2E_WORKERS`.

1. In your worktree, check that it contains the integration branch: `git merge-base --is-ancestor origin/<integration-branch> HEAD`. If it doesn't, `git reset --hard origin/<integration-branch>`. Run `bun install` in `web/` if `web/node_modules` is missing.
2. Read the spec (`gh issue view <spec>`) and your ticket. Every checkbox and listed test is in scope, and nothing else is. Where your ticket's tests cover fewer widths, insets or inputs than the spec's Testing Decisions, test the spec's: #137's ticket #138 tested a Docked video at 390px only, and the notice stack overlapped the Dock from 724px up.
3. Read `CODING_STANDARDS.md`, `DESIGN.md` and `GLOSSARY.md` for the area you change, then build test-first with the `tdd` skill.
4. Commit on your branch after each green slice (Conventional Commits, citing the ticket, ending with the Co-Authored-By line the session gives). A run that stops early then leaves reviewable commits, not an uncommitted diff. Don't push.
5. Validate before reporting:
   - `make check`;
   - when `web/` changed, `make e2e` with your port and workers;
   - when you added or edited specs, `scripts/burn-in.sh` with `BASE=origin/<integration-branch>`;
   - for each new test, evidence that it fails on the base code: `scripts/expect-red.sh` with your `web/src` change reverted.

   Run long Playwright commands in the background and stop them with TaskStop. Other implementers run Playwright on this machine at the same time, so stop only your own runs; `pkill` by pattern stops theirs too. Stashing is shared across worktrees, so test against the base code with a patch through `expect-red.sh` or `load-compare.sh`.
6. Before reporting, merge `origin/<integration-branch>` into your branch. If the merge brought changes, re-run lint, the unit tests and the specs both sides touch.
7. Report in under 200 words:
   - the final commit and `git rev-parse HEAD^{tree}`;
   - each validation command with its pass counts;
   - anything left undone or in doubt;
   - what a later ticket should know: shared helpers, custom properties, required props.

Full local suites at 12 or more workers fail some `header.e2e.ts` reader specs with `net::ERR_INSUFFICIENT_RESOURCES`, while CI and the spec run alone pass; the cause is still open. When a failure prints that note, re-run its spec alone before chasing it.
