### Fixed
- **Claude agents on Dominus's own host work like background agents again.** Ticket drafts no longer end in "Draft gone", ticket agents stay tied to their ticket, log agents stay off the Board, and diagrams show in the app.
- **A resumed agent keeps its job and its settings.** Resuming one used to leave two jobs behind, and Stop could act on the old one.
- **/clear no longer splits an agent in two.** It used to leave one that worked forever and one you couldn't stop.
- **An agent that asks something before it starts shows in Needs.** One waiting on a repo's `.mcp.json` used to say it was working.
- **An agent's terminal takes Ctrl+B and Shift+Enter, copies text and opens links.** Opening one that isn't running now says so.
- **Notes and proposals from a hosted agent stay its own.** Some could land on an unrelated tab.
- **Records of ended agents are cleaned up.** They're removed after two weeks, and History keeps the conversation.
- **A sandboxed agent can't write job records.** They name the program Dominus runs outside the sandbox.
