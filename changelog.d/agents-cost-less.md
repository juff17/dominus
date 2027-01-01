### Improved
- **Agents no longer list every other agent.** The `list_agents` tool is gone from Dominus's MCP server: nothing in Dominus needs it, and one answer could hold about 95 KB. The app and the API still list your agents.
- **An agent's shell commands wait less.** The check that fetches before a new worktree now leaves at once when a command makes none.
- **Ticket draft writers start lighter.** They no longer start a browser server, which writing a ticket doesn't need.
