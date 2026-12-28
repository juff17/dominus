### Fixed
- **Cleaning up a worktree no longer runs programs its git config names.** Dominus runs git there outside the sandbox, so an agent could have used that to get out of it.
- **Checking out a PR for review no longer runs the repo's git hooks.** The PR itself could have supplied one.

### Internal
- **The rules agents read are short and true.** `docs/constraints.md` holds 11 safety and policy rules where it had 104. The rest are tests, or gone, and the check fails when the page grows past 15 or names code that is gone.
- **Static checks see more.** Lint rules cover every script and test file, and new checks catch code only tests use and `git` run without its safe options.
