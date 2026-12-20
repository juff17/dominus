---
name: review
description: >
  Review a change without testing it: the entry point that runs
  `dominus:check --review-only`. Use only when a prompt names `/dominus:review`.
  For a request in plain words, use `dominus:check`.
license: MIT
---

# review: `dominus:check`, review half only

Run the `dominus:check` skill with the Skill tool now, before anything else.
Its arguments are everything this prompt gave after `/dominus:review`, the
facts under the first line included, with `--review-only` added to the end of
the first line. Then follow that skill to its end. This page adds nothing
else.
