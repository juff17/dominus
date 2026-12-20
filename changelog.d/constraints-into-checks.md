### Fixed
- **A repo's git config can't run programs outside the sandbox.** Fetches, pushes and remote checks that Dominus runs now name git's own upload and receive programs, which a repo's `uploadpack` or `receivepack` setting used to replace.
- **The approval guard refuses commands nested too deep to read.** A token read hidden inside 41 nested `$( )` or 9 nested `bash -c` got past it before.
- **Planted links and pipes can't redirect or hang Dominus.** Its shell logger, watcher locks and the diagram pane now read and write only plain files in the folders agents can write.
- **A proposal sweep removes only the file it read.** A proposal file naming another one's id can no longer get that file deleted.
- **The MCP login step finishes in time.** It now always ends within Claude Code's 10 second limit.

### Internal
- **Rules live in checks.** About 130 of the 204 rules in docs/constraints.md are now tests or lint rules that say why when they fail, or are gone. The 74 that stay are traps no check can hold.
