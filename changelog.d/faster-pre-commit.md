- Pre-commit runs only the lint, type check, `unit` and `hub` hooks. The `contract`, `api` and
  `mods` suites need tmux, Unix sockets or the `claude` CLI, so they failed in Claude Code's
  sandbox and slowed every commit. CI still runs them on every PR.
