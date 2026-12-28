### Fixed
- **An approval cut off by a crash says so.** It went back to waiting as if nothing had happened, even when the push or comment had already gone out. Now it shows as failed and asks you to check the PR.
- **A full disk no longer turns a sent approval into a failed one.** You're told it went out, it's never sent twice, and its outcome is saved once there is room.
- **A `gh` or `glab` that won't stop can't block PRs for good.** It's killed 5 seconds after its time is up.
- **A broken answer from Jira no longer empties your board.** The tickets read before stay, with the error.

### Internal
- **Chaos tests.** `npm run chaos` kills dominusd, fills the disk, hangs `gh`, `glab` and Jira, and ends agents, then checks that each case fails without the code that recovers from it.
