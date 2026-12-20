# Evidence and the Jira comment

Every run keeps a record of what was tested and how. A run with a ticket
where every case passes, or was deferred by the user, proposes one Jira
comment with the proof.

## The run folder

The run folder is the one SKILL.md's step 5 names. Make it before the first
case.

| File | Holds |
| --- | --- |
| `plan.md` | The cases, written before running, each with where it came from, its steps and the expected result |
| `report.md` | The run's one report. The test half's section holds the env, and one row per case with its status, what was fixed, links to its evidence, and what the logs showed or why they weren't watched |
| `screens/NN-*.png` | Frontend screenshots, in flow order |
| `terminal/NN-*.png` | Backend and eval output screenshots in order, beside the `.ansi` they came from |
| `http/NN-*.http` | Each request, secrets blanked, and its response |
| `logs.md` | What the backend logged during the run (`logs.md` in these references) |
| `commands.log` | Every command run, its exit code and how long it took |
| `fixes.md` | What you changed and why, with commit shas |

Write as you go, so a run cut short still shows what was tested. Blank
secrets in every file.

Each case has one status.

| Status | When |
| --- | --- |
| pass | It passed |
| fail | It failed, and the user hasn't deferred it |
| deferred | It failed or can't be met here, and the user answered "Fine, defer it". Keep their reason |
| open | It waits on design (`design-escalation.md`) |

The test verdict is one line with the counts. In a test-only run it is the
first line of `report.md`. Passes come first, then deferred and open cases
apart from them.

| Verdict | When | Example |
| --- | --- | --- |
| `PASS` | Every case passed or was deferred | `PASS 23/23`, `PASS 21/23, 2 deferred` |
| `FAIL` | Any case failed or is open | `FAIL 19/23`, `FAIL 20/23, 1 deferred, 1 open` |
| `BLOCKED` | The run couldn't finish | `BLOCKED 4/23: the app won't boot` |

## The Jira comment

Propose it only when there's a ticket and the run's verdict is `PASS`, so
every case passed or the user deferred it, and the review half, when it ran,
left no [blocking] finding. A failure the user hasn't deferred, an open
design question or a blocked run means no comment. With no ticket, the
summary stays in the chat. With `--feedback`, nothing goes to Jira and
the findings stay in `report.md` and the chat.

1. Draft it in Markdown: two or three lines on what was tested, on which
   commit, and the result, then the screenshots in order with a caption
   each, every page of the terminal screenshots for backend and eval runs,
   one line per fix with its commit, and, when any case was deferred, a
   "Deferred" list with one line per case or criterion and the user's
   reason when they gave one. A deferred case's screenshots and output are
   never posted. Put each screenshot where it goes
   as `![caption](<its file name>)`; one the text doesn't place goes at the
   end.
2. Propose it for approval with the
   `mcp__plugin_dominus_dominus__propose_jira` tool. It shows in the desktop
   app's Approvals, where the user posts, edits or rejects it. Approving posts
   it: the hub attaches the screenshots and posts exactly the approved text
   itself. You never post to the ticket, and the comment tools are denied to
   you.

   - `ticket` is the key, such as `ENG-412`.
   - `body` is the comment.
   - `images` are the screenshots' absolute paths in the run folder, in the
     order the comment names them.

   Keep the answer's `id` and act on its `policy`, the user's rule for Jira
   comments. `ask` means it waits for the user. `agent` means they let you
   approve it yourself with `approve_my_proposal`: read the comment once
   more first, and never use it on one they rejected. `auto` means it's
   being posted already: hear how it went with `wait_for_proposal`.
3. While it waits for the user, ask one AskUserQuestion: header "Jira",
   question "The Jira comment for <KEY> is waiting for your approval.
   Done?", options "Done", "Stop". Whatever the policy, then read the
   proposal with the `get_proposal` tool and act on its `status`.

   | `status` | Do |
   | --- | --- |
   | `done` | The hub posted it. Put its `result.url` in the report |
   | `failed` | The post failed. Put its `result.message` in the report; the user can approve it again in the desktop app once that's fixed (a token without the comment scopes, say) |
   | `rejected` | Nothing was posted. Say so in the report |
   | `pending` | It's still waiting. Say so in the report and leave it |

Propose one comment, whole. Never post to the ticket yourself, through the
Atlassian MCP, `curl` or a script: what goes up is only ever the text you
proposed, approved by the user or their rule and posted by the hub.
