# Opening the PR

The branch name holds the ticket key as the tracker writes it
(`ENG-412-retry-failed-payouts`), so Jira's development panel links the
branch, its commits and the PR to the ticket, when the site has the
GitHub or GitLab app for Jira. Put the key in the title too.

1. If the branch already has an open PR (`list_prs`, or
   `gh pr list --head <branch>` / `glab mr list --source-branch <branch>`),
   propose a push to it with `propose_push` instead.
2. Otherwise call `propose_open` with the worktree's absolute path, the
   title `<KEY>: <summary>` (the tracker's summary word for word), the body,
   a `handoff` for the agent that will watch the PR, and the tests, lint,
   review and app test you ran as `checks`. The tool's description says
   what the body holds and when the hub refuses it. In the body, say in a
   few lines what was reviewed, what was tested in the running app and how,
   and anything deferred or skipped with the reason. Name no path on this
   machine there.
   Follow the repo's PR template when it has one. Otherwise use these headings
   in this order, short enough to read in a minute:

   | Heading | Holds |
   | --- | --- |
   | `## Why` | The problem, and the ticket's link |
   | `## What changed` | What is different for a user or a caller, not a list of files |
   | `## Tradeoffs` | Only an option you turned down that a reviewer would ask about |
   | `## Blast radius` | What else uses the changed code and could break, and why it doesn't. "Nothing outside this screen" is an answer |
   | `## Verification` | What was reviewed and tested and how, then what wasn't |

   Leave out Tradeoffs when it's empty, never the others.
3. Wait for it with `wait_for_proposal`. Done: give the user the link from
   its message. If they want it watched, they can start
   `/dominus:pr-babysit <link>`; don't start it yourself.

Don't move the ticket after opening it. If the site's automation moves it
when the PR opens, that's fine; leave it.

A bug's PR body also shows the test or reproduction failing before the fix
and passing after it, a few lines of output each with secrets blanked. When
there is no test, it says why.
