# CI after a clean rebase

A clean rebase starts a new pipeline on both hosts. Its test results can be reused only when an earlier pipeline passed on the same files. When the base moved since that pipeline, the rebased files were never tested, so a full run is the right answer.

| | GitHub | GitLab |
|---|---|---|
| Push that moves the head | Starts a new `pull_request` run (`synchronize`). It tests the head merged into the base, and doesn't run while the PR conflicts | Starts a new merge request pipeline |
| Checks from the old head | Don't count: required checks must pass on the latest commit | The new head has its own pipeline, which must pass when **Pipelines must succeed** is on |
| Skip CI on the push | Unsafe. `[skip ci]` leaves required checks pending, which blocks the merge | Unsafe. `git push -o ci.skip` skips branch pipelines only, and `[skip ci]` in the title skips every later merge request pipeline too. `skip_ci` on the rebase API and **Rebase without pipeline** leave a skipped pipeline, which blocks the merge, or lets untested code merge when **Skipped pipelines are considered successful** is on |
| Test the merged result | Always on for `pull_request` | Merged results pipelines and merge trains (Premium). Both still start a pipeline on every push |
| Reuse results for the same files | No built-in option, but a workflow can look up its earlier runs, and a job skipped by `if` counts as passed | No built-in option. A project would have to write it into its own `.gitlab-ci.yml` |
| What Dominus does | Its own CI reuses the results, as below | Nothing: no safe option works from outside the project |

Babysitting never skips CI in other repos, because their pipelines are theirs to change. To get fewer runs there, turn off the rule that rebases a branch that is only behind.

## In this repo

`scripts/ci-tested.sh` runs in the `changes` job. The test jobs are skipped only when all of this holds:

- an earlier run on the branch passed, and merged the old head into the same base commit
- merging that old head again, without conflicts, gives exactly the files under test
- the old head was behind that base, the new head is on top of it, and both have the same number of commits

A conflicted rebase, a fix commit, a moved base, or any error in the lookup runs everything. So does **Re-run all jobs**. `secrets` and `audit` always run, because they check the commits and today's advisories.

Of the 300 PR runs before this change, 12 tested the same files as the run before them after a rebase, and 5 of those came after a pass and would have been skipped.

Require only `ci-ok` on `main`. It always runs, and it counts a skipped job as passed. Don't require a matrix job such as `unit (26)`: a skipped matrix job may not report under that name, and the PR would wait for it.
