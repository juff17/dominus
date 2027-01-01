# The test half

Prove the change works in the running app, the way a QA tester would. Each
track has its own files, beside this one.

| Track | Files |
| --- | --- |
| Frontend | `frontend.md`, `ui-qa-checklist.md`, `design-escalation.md` |
| Backend | `backend.md`, `terminal-capture.md` |
| Agent | `agents-evals.md`, `terminal-capture.md` |
| Every run | `evidence.md`, `logs.md` |

## 1. Pick the tracks

Read the diff (`git diff origin/<base>...HEAD`) and pick only the tracks it
calls for. One change can need several.

| Track | When the diff touches |
| --- | --- |
| Frontend | UI components, styles, routes or client state |
| Backend | Handlers, services, queries, migrations or API schemas |
| Agent | Prompts or prompt blocks, tool schemas or descriptions, model config, or code whose output reaches a prompt |

## 2. Write the test plan

Before running anything, write `plan.md` in the run folder (`evidence.md`).
List each case with where it came from, its steps and the expected result.
The cases come from the acceptance criteria and from each track's file, sized
to what the diff changes.

### Which cases run on the old version too

A case about behavior the change alters runs twice, on the old version and on
the new one, so the result shows what the change did. Mark those cases in the
plan. A new screen or endpoint has no old version and runs once. The agent
track has its own comparison (`agents-evals.md`).

1. Once the app is known to start, make the old version's worktree in the run
   folder, at the commit the branch began from:
   `git worktree add --detach <run folder>/base $(git merge-base origin/<base> HEAD)`.
2. Start it as step 3 says, on its own port, with its own data. The two never
   share a database, since the branch's migrations would change it for both.
   When both can't run at once, run the old one first, then stop it.
3. Run the same steps on each. Expect the old version to show the old
   behavior, or the bug. When it already passes the case, the case doesn't
   test the change: fix the case.
4. After the last case, or when the run stops early, stop the old version and
   remove its worktree with `git worktree remove --force <run folder>/base`.
   Force is for this folder alone, because the app leaves files in it.

Leave the old version out, and say so in the report, when it won't start, when
starting it takes longer than the tests, or when you test on a deployed
environment. The case still counts on the new version alone.

## 3. Boot the app

When the prompt names an environment whose URL isn't on this machine, test
there and boot nothing. First check that it runs the change, from its version
page, its build or the new behavior itself. If it doesn't, or you can't tell,
ask with AskUserQuestion. Options: "It's deployed", "Test locally", "Stop".
Fixes the review half committed aren't pushed, so a deployed environment
doesn't have them: say so in the question.

With `Role: worker`, the change isn't pushed yet, so a deployed environment
can't run it. Don't ask: use the environment only to see how the app behaves
without the change, test the change itself locally, and say so in the report.

Otherwise check whether the app is already running, and whether it runs this
worktree's latest code, the review half's fixes included. If it's stale,
rebuild or restart it.

If it isn't running, follow the `dominus:run-app` skill, which starts it from
the repo's own page, `docs/run-app.md`. Its Drive, Features and Stop sections
serve steps 5 and 7 too. With no such page, start it the way the repo's other
docs say (its README, CLAUDE.md, scripts or compose file), and wait until it
answers. Then recommend the page in your summary, in one line: "This repo has
no docs/run-app.md. With one, agents know how to run it. Ask me to write it."
Never write it in a run that wasn't asked to. When it
needs services outside this repo, start them if that's quick to work out.
Otherwise ask the user to boot the app.

Never guess how it runs. If that's unclear, or it won't start, ask with
AskUserQuestion, giving what failed and the last log lines. Options:
"Retry", "I've started it", "Stop".

A local server can't be reached from a sandboxed command. If a call to
localhost is refused under the sandbox, say so and ask. Options: "I'll start
it outside the sandbox", "Stop".

Note every container and process you start for the test, so step 7 can stop
them.

## 4. Log in

Use the environment's account when the prompt names an environment, else the
one the user's instructions or the repo's docs name. A credential is given as
the name of a variable. Use it by that name and never print it, log it or put
it in a file:

- In a script, run it through the `dominus-env` command the prompt gives. It
  sets the variables for that script alone and hides secrets in its output.
  Write `$PASSWORD` in the script, never the value.
- In the browser, type the secret's name exactly and Playwright fills in the
  value. Take no screenshot and record no video while you type a secret or a
  page shows one.

If no account is named, or login fails, ask with AskUserQuestion, giving the
URL and the account you tried. Options: "Use another env var", "I'll log in
in the browser", "Stop".

## 5. Run each track

Before the first case, start watching the logs of the services under test,
local or in the environment you test on, as `logs.md` says. Check them after
every case: an error the case caused fails it.

Follow the track's file. With `--fix`, fix a failure and run that track
again from its start. A fix made here isn't reviewed again, so list it in the
report. With `--feedback`, record the failure in the report, with its
evidence.

When a failure can't be fixed, or an acceptance criterion can't be met or
checked here, ask with AskUserQuestion:

- Header: "Failing"
- Question: name the case or criterion, what failed, and the evidence's
  path
- Options: "Keep fixing" (with `--fix` only), "Fine, defer it", "I'll look
  into it", "Stop"

On "Fine, defer it", mark the case deferred, with the reason the user gave
in their notes, if any (`evidence.md`). On "I'll look into it", it stays a
failure. With `--feedback`, don't ask: record a case that failed as a failure,
and one that can't be checked here as open.

## 6. Evidence

Follow `evidence.md`. The proof goes to Jira, the PR or both, as the user
chose in Settings, and only when every case passed or the user deferred it,
the review left no [blocking] finding, nothing waits on design, the run
wasn't blocked, and the user approves the comment.

With `--feedback`, propose no proof unless `--proof` is there too. With
`--proof`, also propose each failed test as a comment on the PR.

## 7. Clean up

Stop the log watch, and the containers and processes you started for this
test, and only those. An app that was already running stays as you found it.
Delete the test data you made where the app allows, and say in the report
what's left.
