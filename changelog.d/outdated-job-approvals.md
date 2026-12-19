### Fixed
- **Old job retries no longer get stuck in Approvals.** When a PR gets a new push, a retry, manual job or deployment from the older commit leaves the list by itself, even if it already failed. History keeps the reason.
