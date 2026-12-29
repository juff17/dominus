### Fixed

- **A ticket or comment with a very long run of spaces no longer hangs Dominus.** Headings, list items and code fences are read at once, in the app and in Jira comments.
- **The approval guard answers faster on commands of thousands of lines.** It looks each folder up on disk once for a command, not once for each line.

### Internal

- **A release works from a checkout with worktrees in it.** `knip` read the tests in `.claude/worktrees` and refused the release's commit.
- **The hooks fuzzer judges the logs gate by what it was sent.** It broke the input, then reported the gate for the tool name from before.
