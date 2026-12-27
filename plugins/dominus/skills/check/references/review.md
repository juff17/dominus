# The review half

The general review is pr-review-toolkit's, called as installed. These steps
add the checks it lacks.

## 1. Run pr-review-toolkit

Follow `toolkit.md`.

## 2. Run the checks the diff calls for

| Check | Run it when | Read |
| --- | --- | --- |
| Coding standards | Always | `${CLAUDE_PLUGIN_ROOT}/references/standards.md` |
| Tests that prove nothing | The diff adds or changes a test, or a helper tests use | `tests.md` |
| Comments | The diff adds or changes comments | `comments.md` |
| State machine | The diff adds or changes state: a status, a flag, a mode, a job or queue state, a timer, or the handlers that set them | `state-machine.md` |
| Tenant isolation | The diff adds or changes data access: a query, a fetch, update or delete by id, a list, search, count or export, a job, a webhook or a cache key | `tenant-isolation.md` |

Skip a check the diff doesn't call for, and don't read its file. Say in the
report which checks ran.

## 3. Merge and rank

Merge the toolkit's findings with your own, one finding per cause, not one
per line. Rank each one.

| Rank | Means |
| --- | --- |
| [blocking] | A bug, a data leak, lost data or a broken acceptance criterion. It must change before merge |
| [should-fix] | Wrong but not breaking, like a missing error path, a missing test for new logic or a misleading comment |
| [nit] | Style, code quality, standards, or not following an existing pattern |

### Prove the [blocking] ones

Reading the code isn't proof that a bug is real. Before a finding goes in as
[blocking], run something that shows it: a test, a small script that calls the
real code, or a request to the app when it's already running. Keep the exact command, what it printed
and what it should have printed.

- Write the script in the run folder, or in your scratchpad when you're
  read-only. Never write it in the repo.
- Never boot the app for this. When only the running app can show it, mark the
  finding "not proven" for now. A run with a test half then makes it a case
  and settles it there. With `--review-only` it stays "not proven".
- Run it on this machine, on data you made. Never run it on a shared
  environment to prove a point.
- The run shows the code is right: drop the finding, and count it in the
  report as checked and dropped.
- It can't be run here: keep the rank, mark it "not proven" and say why, such
  as a service this machine can't reach. Never drop a finding for that, and
  never call it proven.

[should-fix] and [nit] findings need no run.

### Name the fact the change rests on

Most changes that look risky are safe because of one fact, such as "nothing
else reads this column" or "this call never runs twice". Find that fact, and
look for it where a search for callers stops: stored data, the JSON an API
returns, another service that reads it, the version of a library, the order
things run in. Prove it with a run, or mark it "not proven". Skip this for a
diff that changes no behavior.

## 4. Act on it

With `--fix`, fix the [blocking] findings first, then [should-fix], then
[nit]. Clean up comments in one commit. A state-machine or tenant fix gets a
test that replays the bug. Run pr-review-toolkit's `code-simplifier` last, on
what you changed. List any other missing tests in the report rather than
writing new suites. Commit every fix before the test half starts.

With `--fix`, a finding you leave unfixed must reach the user in Dominus. Nobody
opens `report.md` to look for one. For each [blocking] or [should-fix] finding
left, do the first that fits:

| The run | Do |
| --- | --- |
| `Role: worker` | Hand it back with its file:line and why it was left. The agent that called you shows it to the user with the PR |
| The branch has an open PR | Propose it as a comment on the PR, as with `--feedback` below. Its `context` starts with why you left it. Take its `line` from the PR's pushed head, since your fixes aren't there yet. After the test half, wait for the user as `approvals.md` says |
| Neither | Name it in the summary, above the closing question |

Count the [nit] findings left in the summary, and leave it at that.

With `--feedback`:

1. Read the PR's existing comments and earlier proposals first, as
   `approvals.md` says under "Read what's already there", and take back the
   ones that no longer hold, as it says next.
2. Write each new finding as a comment the way `peer-comments.md` says.
3. Propose each one for approval, as `approvals.md` says under "Propose the
   comments". Don't wait for the user here: SKILL.md's step 5 does.

## 5. Write it down

The review's section of the report holds the checks that ran, and every
finding with its rank, file:line, what's wrong and what happened to it.
That's fixed in `<sha>`, proposed, posted, rejected, or left and why. State
machines go in with their diagrams. A [blocking] finding also has its command
and output, or "not proven" and why. The fact the change rests on goes first,
with its proof.
