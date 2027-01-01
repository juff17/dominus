# Evidence and the proof

Every run keeps a record of what was tested and how. A run where every case
passes, or was deferred by the user, proposes the proof as a comment on the
Jira ticket, the PR, or both, as the user chose in Settings.

## The run folder

The run folder is the one SKILL.md's step 5 names. Make it before the first
case.

| File | Holds |
| --- | --- |
| `plan.md` | The cases, written before running, each with where it came from, its steps and the expected result |
| `report.md` | The run's one report. The test half's section holds the env, and one row per case with its status, what was fixed, links to its evidence, and what the logs showed or why they weren't watched |
| `screens/NN-*.png` | Frontend screenshots, in flow order |
| `videos/NN-*.mp4` | Short videos of what a before and an after screenshot can't show (`video.md`) |
| `terminal/NN-*.png` | Backend and eval output screenshots in order, beside the `.ansi` they came from |
| `http/NN-*.http` | Each request, secrets blanked, and its response |
| `logs.md` | What the backend logged during the run (`logs.md` in these references) |
| `commands.log` | Every command run, its exit code and how long it took |
| `fixes.md` | What you changed and why, with commit shas |

A case that ran on the old version too has a Before and an After in its row.
Name its files `NN-<case>-before` and `NN-<case>-after`. Only the After decides
its status. In the proof, show the two together and caption the first "Before
this change". A Before that shows the old bug isn't a failing run or a broken
screen, so it can be posted, whatever the other pages say about those.

Write as you go, so a run cut short still shows what was tested. Blank
secrets in every file.

Each case has one status.

| Status | When |
| --- | --- |
| pass | It passed |
| fail | It failed, and the user hasn't deferred it |
| deferred | It failed or can't be met here, and the user answered "Fine, defer it". Keep their reason |
| open | It waits on design (`design-escalation.md`), or with `--feedback` it can't be checked here. Say why |

The test verdict is one line with the counts. In a test-only run it is the
first line of `report.md`. Passes come first, then deferred and open cases
apart from them.

| Verdict | When | Example |
| --- | --- | --- |
| `PASS` | Every case passed or was deferred | `PASS 23/23`, `PASS 21/23, 2 deferred` |
| `FAIL` | Any case failed or is open | `FAIL 19/23`, `FAIL 20/23, 1 deferred, 1 open` |
| `BLOCKED` | The run couldn't finish | `BLOCKED 4/23: the app won't boot` |

## The proof

Propose it only when the run's verdict is `PASS`, so every case passed or
the user deferred it, and the review half, when it ran, left no [blocking]
finding. A failure the user hasn't deferred, an open design question or a
blocked run means no proof anywhere. With `--feedback`, no proof is proposed
unless `--proof` is there too, and the results stay in `report.md` and the
chat. With `--proof`, a failed test is proposed as "A failed test" below says.

### 1. Where it goes

Call the `mcp__plugin_dominus_dominus__get_settings` tool when the run has
passed, and read the `value` of the row whose `key` is
`tickets.review.proof`. Read it each time: the user can change it during a
run. With no such row, use `jira`. If the call fails, make it again rather
than guess.

| Value | Propose |
| --- | --- |
| `jira` | One comment on the ticket |
| `pr` | One comment on the PR as a whole |
| `both` | One of each, as two proposals |

The ticket is the one the run was started on, or the one the PR's head branch,
title or description names. In a detached worktree, take the branch from the
PR. The PR is the branch's open one, from the prompt, `list_prs`, or
`gh pr list --head <branch>` / `glab mr list --source-branch <branch>`.

When a chosen place doesn't exist, because there's no ticket or no open PR,
skip it and propose only to the other chosen one. Never use a place the user
didn't choose. With none left, nothing is posted and the summary stays in
the chat. Put each skip in the report, such as "PR proof skipped: no open
PR for this branch".

### 2. Write it

Draft it in Markdown: two or three lines on what was tested, the commit it
was tested on (`git rev-parse --short=12 HEAD` in the worktree), and the
result, then:

- For the PR, one line per case with its result.
- The screenshots in order with a caption each, every page of the terminal
  screenshots for backend and eval runs. Put each where it goes as
  `![caption](<its file name>)`. When two share a name, use the full path. One
  the text doesn't place goes at the end. A video is placed the same way.
- One line per fix with its commit. Fixes aren't pushed by this run, so on
  the PR say which commits it doesn't have yet.
- When any case was deferred, a "Deferred" list with one line per case or
  criterion and the user's reason when they gave one. A deferred case's
  screenshots and output are never posted.

GitHub takes pictures only from someone with write access to the repo, and
never on Enterprise Server. The same goes for videos. The hub checks, and refuses a comment that places
one there. Then propose it again with every screenshot left out of the text
and still in `images`: the user sees them beside the comment in Approvals, and
they aren't posted. Quote the few lines of output that prove a backend or eval
case instead. Wherever the screenshots go, never push them to the repo.

### 3. Propose it

| Place | Tool | Arguments |
| --- | --- | --- |
| Jira | `mcp__plugin_dominus_dominus__propose_jira` | `ticket`, the key, such as `ENG-412`, `body` and `images` |
| PR | `mcp__plugin_dominus_dominus__propose_comment` | `comments` with one comment: `prUrl`, `body` and `images`, and no `path` or `line`, so it goes on the PR as a whole |

`images` are the screenshots' and videos' absolute paths in the run folder, in the order
the comment names them, up to 20 MB each, or 10 MB on GitHub.

Each shows in the desktop app's Approvals, where the user posts, edits or
rejects it on its own. Approving posts it: the hub uploads the screenshots
and posts exactly the approved text itself. You never post it, and the
comment tools are denied to you.

Keep each answer's `id` and act on its `policy`, the user's rule for that
kind of comment. `ask` means it waits for the user. `agent` means they let
you approve it yourself with `approve_my_proposal`: read the comment once
more first, and never use it on one they rejected. `auto` means it's being
posted already: hear how it went with `wait_for_proposal`.

When you test again in the same session, withdraw an earlier PR proof that
is still pending or failed with `withdraw_proposal`. A new Jira one replaces it by itself.

A refused proposal goes in the report with its reason, such as no Jira login.
Fix what you can, such as a screenshot's name, and propose it again. Either
way, still propose to the other chosen place.

### 4. Hear how it went

With `--feedback`, skip the question here: SKILL.md's step 5 asks once, for
the proof and the comments together, after the cleanup. Then read each proposal
as below.

Otherwise, while any waits for the user, ask one AskUserQuestion: header "Proof",
question "The test proof for <KEY or branch> is waiting for your approval
(<Jira, PR, or Jira and PR>). Done?", options "Done", "Stop". Whatever the
policy, then read each proposal with the `get_proposal` tool and act on its
`status`.

| `status` | Do |
| --- | --- |
| `done` | The hub posted it. Put its `result.url`, or its `result.message` when it has none, in the report |
| `failed` | The post failed. Put its `result.message` in the report. The user can approve it again in the desktop app once that's fixed (a token without the comment scopes, say) |
| `rejected` | Nothing was posted there. Say so in the report |
| `pending` | It's still waiting. Say so in the report and leave it |

Propose each comment whole. Never post one yourself, through the Atlassian
MCP, `gh`, `glab`, `curl` or a script: what goes up is only ever the text you
proposed, approved by the user or their rule and posted by the hub.

## A failed test

Only with `--proof`, and only for a case that ran and failed. One that couldn't
be checked is open: it holds the proof back and goes in the report and the
summary, not on the PR. Propose each failure as a comment on the PR, whatever
`tickets.review.proof` says and even when the run is blocked, and never on the
ticket. No open PR means it stays in the report.

First read what's already on the PR, as `approvals.md` says. Then propose one
comment per cause with `mcp__plugin_dominus_dominus__propose_comment`, not one
per case, each with `prUrl` and no `path` or `line`:

- `body` names the case, the commit it was tested on, the steps, what was
  expected and what happened. Quote the few lines of output or log that show
  it, with secrets blanked. When a review finding already explains the cause,
  say so in a line.
- `images` are that case's own screenshots, placed as "Write it" says.
- `context` is why it fails, as far as you know, with `path:line`, and the
  path of its evidence in the run folder.

Act on each answer's `policy` as `approvals.md` says. Don't wait here:
SKILL.md's step 5 does.
