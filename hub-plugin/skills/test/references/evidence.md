# Evidence and the Jira comment

Every run keeps a record of what was tested and how. A run with a ticket
where every track passes proposes one Jira comment with the proof.

## The run folder

`~/.local/state/agent-hub/runs/<KEY>/test-<YYYYmmdd-HHMMSS>/`, outside the
repo. With no ticket, `<KEY>` is the branch name.

| File | Holds |
| --- | --- |
| `plan.md` | The cases, written before running, each with where it came from, its steps and the expected result |
| `report.md` | The verdict, branch@sha, env, and one row per case with pass or fail, what was fixed, and links to its evidence |
| `screens/NN-*.png` | Frontend screenshots, in flow order |
| `terminal/NN-*.png` | Backend and eval output screenshots in order, beside the `.ansi` they came from |
| `http/NN-*.http` | Each request, secrets blanked, and its response |
| `commands.log` | Every command run, its exit code and how long it took |
| `fixes.md` | What you changed and why, with commit shas |

Write as you go, so a run cut short still shows what was tested. Blank
secrets in every file. The first line of `report.md` is the verdict with
the counts: `PASS 23/23`, `FAIL 19/23`, or `BLOCKED 4/23: the app won't
boot`.

## The Jira comment

Propose it only when there's a ticket, every track passes, and nothing is
open in `design-escalation.md`. With no ticket, the summary stays in the
chat. With `--feedback`, nothing goes to Jira and the findings stay in
`report.md` and the chat.

1. Draft it in Markdown: two or three lines on what was tested, on which
   commit, and the result, then the screenshots in order with a caption
   each, every page of the terminal screenshots for backend and eval runs,
   and one line per fix with its commit. Put each screenshot where it goes
   as `![caption](<its file name>)`; one the text doesn't place goes at the
   end.
2. Propose it for approval with the
   `mcp__plugin_dominus_dominus__propose_jira` tool. It shows in the Agents
   tray and the desktop app's Approvals, where the user posts, edits or rejects it. Approving posts
   it: the hub attaches the screenshots and posts exactly the approved text
   itself. You never post to the ticket, and the comment tools are denied to
   you.

   - `ticket` is the key, such as `ENG-412`.
   - `body` is the comment.
   - `images` are the screenshots' absolute paths in the run folder, in the
     order the comment names them.

   Keep the answer's `id`. When its `policy` is `agent`, the user has let
   you approve Jira comments yourself with `approve_my_proposal`. Read the
   comment once more first, and never use it on one they rejected.
3. Ask one AskUserQuestion: header "Jira", question "The Jira comment for
   <KEY> is waiting for your approval. Done?", options "Done", "Stop". Then read the
   proposal with the `get_proposal` tool and act on its `status`.

   | `status` | Do |
   | --- | --- |
   | `done` | The hub posted it. Put its `result.url` in the report |
   | `failed` | The post failed. Put its `result.message` in the report; the user can approve it again in the desktop app once that's fixed (a token without the comment scopes, say) |
   | `rejected` | Nothing was posted. Say so in the report |
   | `pending` | It's still waiting. Say so in the report and leave it |

Propose one comment, whole. Never post to the ticket yourself, through the
Atlassian MCP, `curl` or a script: what goes up is only ever the text the user
approved, posted by the hub.
