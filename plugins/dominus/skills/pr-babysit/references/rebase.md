# Rebasing

All rebases are local, in the babysit worktree on its local
`babysit-PR<number>` branch. Fix commits already on the branch are rebased
with it. You never push. The user reviews and pushes.

## When

Keep the branch on the newest base: rebase on every `[behind]` and
`[conflict]`, as the latest `[settings]` line allows. It names two settings:

- **clean rebase**: on, rebase a branch that is behind once the current
  head's pipeline has ended (its `[pipeline]` line), not while it still runs.
  A rebase restarts CI, so rebasing on every `[behind]` while other PRs merge
  means no pipeline ever finishes. When the host requires a rebase before
  merge, or the branch conflicts, rebase at once. Off, don't
  rebase a branch that is only behind: note the count for the briefing, and
  notify once if the host requires a rebase before merge.
- **conflicted rebase**: on, resolve conflicts as the steps below say. Off,
  on the first conflict run `git rebase --abort`, notify once that the
  branch conflicts, and leave it to the user.

With both off, don't rebase at all. The user can always ask for one.

Each setting also says how its push is approved. You don't pick that: the
push proposal works out whether the rebase was clean from git, and the user's
rules choose. A rebase that changes any commit beyond what git would do on its own
counts as conflicted, so never fold a fix into a rebased commit: commit it on
top.

`[behind]` comes again while the PR stays behind, each time it falls further
behind or its head moves (your push landed, but the base moved on). Note the
count and wait for the head's `[pipeline]` line, then rebase once onto the
newest base. The new push replaces the one still waiting, so the user
approves one push onto the newest base.

## Steps

The base is on the PR repo's own remote, `base_remote` in the saved
facts, which `--recall` prints (`<base-remote>` below). On a fork PR that isn't
`remote`, which is the fork's: its own `<base>` may be stale or hold the
fork's own commits.

1. `git fetch <base-remote> <base>` (retry on lock errors, as in SKILL.md step 3).
2. Check the PR head is still `lease_sha` (the worktree may have fix commits
   on top). If the PR moved, handle the `[push]` first.
3. Record the starting point: `old_head=$(git rev-parse HEAD)` and
   `old_base=$(git merge-base HEAD <base-remote>/<base>)`.
4. `git rebase <base-remote>/<base>`.
5. For each conflict:
   - Read both sides and the base commits that caused it:
     `git log --oneline $old_base..<base-remote>/<base> -- <file>`.
   - Keep the intent of both sides. The branch's change applies on top of
     what the base now does. Never drop one side to make it compile.
   - `git add <file>`, then `git rebase --continue`.
   - If a conflict needs a decision you can't make from the code (two
     incompatible behaviors, deleted code the branch still needs), run
     `git rebase --abort`, notify, and ask the user to choose ("Want me to
     keep it or drop it?"), whatever the conflicted rebase setting says.
     Redo the rebase with their answer.
   - Never use `git rebase --skip`, and never resolve a whole file with
     `--ours` / `--theirs` without reading it.
6. Verify: run every check CI runs that finishes in a few minutes: the
   linter, type check, unit tests and any ratchet or quality scripts (in
   dominus, `npm run ratchets`). Run a slow suite, such as end-to-end or
   desktop tests, only when the branch or the conflict touches what it tests,
   and give it a timeout. If something fails because of
   the rebase, fix it as part of the conflict resolution and run them again.
   If it fails on the base branch as well, say so and don't fix it.
7. Propose the push (SKILL.md step 6), then brief with the rebase item format in [briefing.md](briefing.md):
   the new base, each conflict and how both sides were kept, and lint and
   test results. Keep `$old_base` and `$old_head` so you can give
   `git range-diff $old_base..$old_head <base-remote>/<base>..HEAD` or an undo
   (`git reset --hard $old_head`) if the user asks.
