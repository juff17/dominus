### Fixed
- **Cleaning up a worktree no longer runs programs its git config names.** Dominus runs git there outside the sandbox, so an agent could have used that to get out of it.
- **Checking out a PR for review no longer runs the repo's git hooks.** The PR itself could have supplied one.

### Internal
- **The rules agents read are shorter and true.** `docs/constraints.md` was checked against the code: wrong, outdated and one-off rules are gone, and what a tool can check is now a test or a lint rule.
- **Static checks see more.** Lint rules cover every script and test file, and new checks catch code only tests use and `git` run without its safe options.
