### Fixed
- **Monitors keep up when several PRs merge at once.** A pipeline watch no longer starts on a PR
  that's already babysat, and a retry on a PR's old head is refused, so it can't cancel the newer run.
- **Babysitters stop chasing every merge.** They read a failure's log before deciding what it is,
  and rebase once the head's pipeline has ended.

### New
- **Scheduled retries.** A GitHub retry approved while its run is still going waits under
  Scheduled in Approvals and runs by itself when the run ends. Cancel it there.
