---
name: test
description: >
  Test a change in the running app without reviewing it: the entry point that runs
  `dominus:check --test-only`. Use only when a prompt names `/dominus:test`.
  For a request in plain words, use `dominus:check`.
license: MIT
---

# test: `dominus:check`, test half only

Run the `dominus:check` skill with the Skill tool now, before anything else.
Its arguments are everything this prompt gave after `/dominus:test`, the
facts under the first line included, with `--test-only` added to the end of
the first line. Then follow that skill to its end. This page adds nothing
else.
