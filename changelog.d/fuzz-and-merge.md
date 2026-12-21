### Internal
- **The approval guard is fuzzed every night.** Generated commands run in real bash against a fake token, and any that get past the guard fail the run.
- **A low-risk merge rule, switched off.** Docs, test-only and patch-update PRs can merge themselves once you turn it on and main has been green for two weeks.
