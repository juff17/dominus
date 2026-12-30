### Fixed
- **Shared worktrees are kept.** Closing a session no longer deletes a folder that a stopped session would restart in.
- **Quiet agents come back after a reboot.** One untouched for three days was hidden instead of restarted.
- **Closed agents stay closed.** One you closed while it waited to carry on could start again.
- **Failed deletes are said.** When a session's worktree can't be deleted, the message says so.
- **Branch names with a slash work.** Their worktrees get a flat folder, so cleanup and reopening find them.
- **Starts waiting for trust aren't lost quietly.** If Dominus restarts before you trust the folder, a note names what didn't start.
