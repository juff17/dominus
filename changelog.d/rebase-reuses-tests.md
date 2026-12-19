### Internal
- **A clean rebase can skip this repo's tests.** When an earlier run of the PR already passed on exactly the same files, CI reuses its results. `docs/rebase-ci.md` says when, and why GitLab has no safe way.
