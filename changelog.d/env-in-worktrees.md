### Fixed
- **Worktrees keep their Jira and Kibana settings.** Dominus run from a git worktree now reads the main checkout's `.env`, so agents can test in worktrees without copying it in.
