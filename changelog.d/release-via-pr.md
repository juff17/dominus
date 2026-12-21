### Internal
- **Release through a PR.** `scripts/release.sh` now opens a `release-vX.Y.Z` PR when run from `main`, waits for required checks, squash-merges it, and then tags and publishes from the merged commit.
