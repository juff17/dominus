### Fixed

- **Stopped agents stay on the Board.** When Claude Code's list of agents couldn't be read once, stopped background agents left the Board until the next read.
- **Approvals survive a slow start.** When that list couldn't be read right after Dominus started, a stopped agent's waiting approvals were deleted after a minute.

### Internal

- **Unit tests that prove more.** About 60 weak tests now fail when what they name breaks, and the riskiest untested code has tests, such as updates, deleting worktrees and stopping monitors.
- **Checks for weak tests.** A test that waits a fixed time or limits itself by the clock is refused, and so is text put in the page as markup.
