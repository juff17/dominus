### Fixed
- **Ticket agents no longer stop to ask about a worktree that isn't there.** A leftover git lock file could keep an agent from making its ticket's worktree, and Claude Code then asked you to approve entering the missing folder.
