# Find the change

The first step of review and test: pick the mode, then find the branch.

## The mode

The mode is a block in `${CLAUDE_PLUGIN_ROOT}/references/`. Read it before
step 3.

| Flag | Read |
| --- | --- |
| `--fix` | `allowed-edits.md` |
| `--feedback` | `feedback-only.md` |
| none | Your own ticket branch gets `--fix`, someone else's PR gets `--feedback`. Ask if unsure |

## The branch

For a ticket, read it through the Atlassian MCP. Its branch is the one named
`<KEY>-*`, or the PR linked on the ticket.

```bash
git fetch --quiet origin
git worktree list | grep -i <KEY>
git branch -a -i --list '*<KEY>*'
```

With `Worktree:` in the prompt, that is the branch, and you need not look.
With `Folder:`, look for that branch in each git repo under the folder, up
to three levels down. Of several, take the one with a worktree, else the one
with the newest commit. If none turns up, ask with AskUserQuestion.

For a PR or MR link, take its head branch and base from `gh pr view` or
`glab mr view`. For a branch, compare it with `origin/<default>`.

## Say what you found

Before going on, say in one line which branch you're on and where: its
worktree, found or made, or the repo you read it from. Give the number of
commits it has past its base, and name any other branches that matched. For
example "Found `ENG-412-retry-failed-payouts` with 3 commits in its worktree,
reviewing it there".
