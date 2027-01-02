# Handling pipeline events

`[failed]`, `[manual]`, and `[stuck]` lines carry `id=` and a URL. The id is
the GitHub check run id (the same as the Actions job id), a GitHub commit
status context (`status:<name>`), a workflow run (`run:<id>`), or the GitLab
job id.

## Read the failure

Fetch only the end of the log:

| Host | Command |
|------|---------|
| GitHub Actions job | `gh api repos/<owner>/<repo>/actions/jobs/<id>/logs \| tail -n 200` |
| GitHub commit status (`status:`) | External CI; the log is behind the URL. Report the URL. |
| GitLab job | `glab api "projects/<url-encoded path>/jobs/<id>/trace" \| tail -n 200` |
| GitLab bridge (child pipeline) | `glab api "projects/<path>/pipelines/<child id>/jobs?scope=failed"`, then the trace of each failed job |

Read more of the log only if the cause is not in the tail.

Always read the log before you sort a failure. Never guess the cause from the
job's name, from which jobs are still running, or from a run being cancelled.
A job that failed while others still run is a failure now: handle it at once.

A job marked "(allowed to fail)" does not block the merge. Note it for the
briefing and do not notify.

## Classify it

| Cause | Signs | Do |
|-------|-------|----|
| The branch's code | Test, lint, type, or build errors in files the branch changed, or in code they call | Reproduce locally if it runs in a few minutes. If the fix is obvious (same bar as [feedback.md](feedback.md)), make it in the worktree and commit it on the babysit branch. Look for the pipeline's other failures, run the checks under "Getting changes back to the PR", then propose the push (SKILL.md step 6). With `ci fixes off` in `[settings]`, change nothing: notify with the cause and the fix you would make. |
| The base branch | The same failure on the base branch's latest pipeline | FYI only; a rebase may fix it once the base is fixed |
| Flaky or infra | Runner lost, network or registry errors, OOM, timeout with no code cause, test that passed on the last run | Propose a retry with `propose_job`, `kind: retry` and its reason, such as "runner lost connection". The user's rules may run it at once, once per job. With `retries off` in `[settings]`, don't propose one: notify instead. |
| Cancelled | A `[pipeline] canceled` for the PR's current head, or "The operation was canceled" in the log | Check for a newer run on the same head: `gh api "repos/<owner>/<repo>/actions/runs?head_sha=<sha>"`. If one runs, it replaces this one. If none does, nothing will: propose a retry of each cancelled job |
| Unknown | None of the above | Notify with the key log line and your best guess. If a retry is worth trying, propose one. |

Base branch pipelines: `gh api "repos/<owner>/<repo>/actions/runs?branch=<base>&per_page=5"`
or `glab api "projects/<path>/pipelines?ref=<base>&per_page=5"`.

Never run a retry yourself. Dominus runs it once approved. On GitHub a job
can only be retried once its whole run has ended. A retry approved while the
run still goes comes back as `[approval] ... scheduled`: Dominus runs it by
itself when the run ends, so don't propose it again. A retry on a run whose
head is no longer the PR's head is refused, because it would cancel the newer
run. An outside CI
status (`status:` id) can't be retried from here: give its URL.

## Manual, approval, and stuck jobs

These need a person. With `manual jobs off` in `[settings]`, the default,
propose neither a manual job nor a deployment: notify the user with its link,
and leave it to them. Otherwise propose them, and the desktop app shows them
at once.

- GitLab manual job: `propose_job` with `kind: manual`, `jobId`, `jobName`
  and `jobStage`. The user's rules may play it on its own. A job whose name or
  stage says deploy, release or prod always waits for the user.
- GitHub environment or workflow approval: `propose_job` with
  `kind: deploy`, `jobId` and `jobName`. A deployment approval always waits for the user. If the
  token can't approve it, the `[approval]` failure says so: tell the user to
  approve at the link.
- Stuck: the job is waiting for a runner. Say how long, and whether other
  jobs got runners. Ask "Want me to cancel it?". On yes:
  `gh api -X POST repos/<owner>/<repo>/actions/runs/<run id>/cancel` (GitHub
  cancels the whole run) or `glab api -X POST "projects/<path>/jobs/<id>/cancel"`.
