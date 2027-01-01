### Fixed
- **Deleting a worktree no longer stalls the app.** When an agent closes or its PR merges and its worktree goes, the files are now deleted in the background. Before, all of Dominus stood still until they were gone.
- **Safer deletion of a worktree.** It is checked a second time just before it goes, and comes back whole if an agent wrote to it or started in it meanwhile. A deletion cut off by a restart is undone or finished at the next start.
