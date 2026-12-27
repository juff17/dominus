### Fixed
- **Odd text in a PR comment no longer breaks its page.** A few rare characters could crash the comment view, and a very long run of symbols could freeze it.
- **A strange task name can't upset the Board.** One in an agent's transcript could change how every agent and monitor showed until Dominus restarted.
- **PR links that lead somewhere else are refused.** A crafted link could point a comment or a watch at another part of GitHub or GitLab.
- **Making a worktree runs nothing from the repo's own git settings.** The fetch before it skips programs named there, and still uses a plain `ssh -i` key.
- **An update can't write outside Dominus's own folder.** A release file with a wrong version is now refused.
- **A Jira name with a line break can't add instructions for an agent.** It's told each fact on one line.

### Internal
- **Every place that takes outside input is fuzzed.** Eleven new or rebuilt fuzzers join the API's. They run nightly and by hand, never on a commit or PR, and a release needs 100,000 passed cases from each.
