// Where an agent works, as its card and row say it, shared with the desktop
// app's renderer: so nothing here imports.

type Placed = { worktree?: string; branch?: string }

// A worktree's branch, '' when it is only worktree-<folder>, the name
// EnterWorktree and the hub's own worktrees give it: the folder is named
// from the task's first words, so that branch says no more than the
// agent's title and would crowd it out of a row. A branch named any other
// way (a ticket's, one checked out by hand) is shown.
export const ownBranch = (a: Placed): string => (a.worktree && a.branch && a.branch !== `worktree-${a.worktree}` ? a.branch : '')
