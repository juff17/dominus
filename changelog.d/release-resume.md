### Fixed
- **Log chats notice when nothing changed.** On a busy machine, a slow status read no longer makes Dominus send the same view again with the status missing.

### Internal
- **A stopped release can be picked up.** `scripts/release.sh --resume vX.Y.Z` waits for the release PR's tests, merges, tags and publishes, and a tag is never pushed without its branch.
