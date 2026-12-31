### Improved
- **Agents no longer run in a sandbox.** It worked with Claude only and broke commands. If you used it, agents now run with your full access. Force pushes, pushes to main and reads of `.env`, SSH and cloud login files are still refused.
- **Review-only PR agents are read-only by rule.** Every edit tool, commit and push is refused, but nothing stops a script they run from writing a file.
- **Environments work for every agent.** No sandbox setting refuses them any more.
- **The installer cleans up after the sandbox.** Run it again on Ubuntu to remove the bwrap copy, its AppArmor profile and the Claude Code setting. If you turned on Claude Code's own sandbox, Ubuntu's AppArmor may stop its commands.
