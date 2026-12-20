# The review half

The general review is pr-review-toolkit's, called as installed. These steps
add the checks it lacks.

## 1. Run pr-review-toolkit

Follow `toolkit.md`.

## 2. Run the checks the diff calls for

| Check | Run it when | Read |
| --- | --- | --- |
| Coding standards | Always | `${CLAUDE_PLUGIN_ROOT}/references/standards.md` |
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

## 4. Act on it

With `--fix`, fix the [blocking] findings first, then [should-fix], then
[nit]. Clean up comments in one commit. A state-machine or tenant fix gets a
test that replays the bug. Run pr-review-toolkit's `code-simplifier` last, on
what you changed. List any other missing tests in the report rather than
writing new suites. Commit every fix before the test half starts.

With `--feedback`:

1. Read the PR's existing comments and earlier proposals first, as
   `approvals.md` says under "Read what's already there".
2. Write each new finding as a comment the way `peer-comments.md` says.
3. Propose each one for approval, as `approvals.md` says under "Propose the
   comments". Don't wait for the user here: SKILL.md's step 5 does.

## 5. Write it down

The review's section of the report holds the checks that ran, and every
finding with its rank, file:line, what's wrong and what happened to it.
That's fixed in `<sha>`, proposed, posted, rejected, or left and why. State
machines go in with their diagrams.
