# Checking your own change

Run `dominus:check` once with the Skill tool in this session. It reviews
first, so its test runs on the code the review left. It comes with the
dominus plugin, so there is nothing to install, and starting a separate
reviewer stays the user's choice.

## The prompt to pass

Give it the ticket's link, or the branch when there is no ticket, then `--fix`
and the facts you hold, so it has no repo or branch to ask about:

```
https://acme.atlassian.net/browse/ENG-412 --fix
Ticket: ENG-412 (jira)
Link: https://acme.atlassian.net/browse/ENG-412
Site: https://acme.atlassian.net
Role: worker
Repo: ~/projects/payments
Worktree: ~/projects/payments/.claude/worktrees/ENG-412-retry-failed-payouts (existing branch ENG-412-retry-failed-payouts)
```

Without a ticket:

```
retry-failed-payouts --fix
Asked: retry a payout that failed on a network error, up to three times
Role: worker
Repo: ~/projects/payments
Worktree: ~/projects/payments/.claude/worktrees/retry-failed-payouts (existing branch retry-failed-payouts)
```

- `Asked:` is what the user wants, in a sentence or two. The change is
  reviewed and tested against it.
- `Role: worker` tells the skill that you called it. It then leaves out its
  closing question and hands back to you.
- `Worktree:` is the one you're in, also when you made it yourself.

## Review

The review half reviews your diff against the default branch and commits its
fixes. Fix every [blocking] finding. Leave a [should-fix] or a
[nit] only with a reason. A [blocking] finding you can't fix goes to the user
with AskUserQuestion: header "Blocking", the finding as the question, options
"Keep fixing", "Fine, defer it", "Stop".

## Test

The test half picks its tracks from the diff:

| The diff changes | What it does |
| --- | --- |
| The frontend | Boots the app, logs in, clicks through the changed screens and controls in a browser against the acceptance criteria or what the user asked, and saves screenshots, with a short video only of what they can't show, such as motion |
| The backend | Makes real calls to the running service, checks status codes, responses and the logs, and saves the output |
| An agent's prompts or tool schemas | Runs the agent track |

When the diff is docs or config only and changes nothing that runs, pass
`--review-only` after `--fix` to skip the test. Say "Not tested in the app" with the reason in your report and in the
PR. A config change that alters how the app runs, or a prompt written in
Markdown, is not such a change.

## Before you go on

- If the test changed code, read those commits against
  `${CLAUDE_PLUGIN_ROOT}/references/standards.md`, then run the repo's own
  tests and lint once more.
- A failure the user kept with "I'll look into it", a blocked run or a "Stop"
  means the work isn't finished yet, so no PR. Say what is left, with the branch, the worktree and the
  run folder's path, and stop.
