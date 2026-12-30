### Improved
- **Agents no longer run in a sandbox.** It worked with Claude only and broke commands. If you had it on, your agents now run with your full access. Force pushes, pushes to main and reads of secret files are still refused.
- **Review-only agents are read-only by rule.** Every edit tool, commit and push is refused, but nothing stops a script they run from writing a file.
- **Environments work for every agent.** No sandbox setting refuses them any more.
- **The installer cleans up after the sandbox.** Run it again on Ubuntu to remove the bwrap copy, its AppArmor profile and the Claude Code setting. Claude Code's sandbox in your own sessions then uses the system's bwrap.
