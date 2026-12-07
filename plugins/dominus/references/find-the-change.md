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

With `Folder:`, look for that branch in each git repo under the folder, up
to three levels down. If no branch or several turn up, ask with
AskUserQuestion, one option per candidate.

For a PR or MR link, take its head branch and base from `gh pr view` or
`glab mr view`. For a branch, compare it with `origin/<default>`.
