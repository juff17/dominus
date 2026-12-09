type Placed = { worktree?: string; branch?: string }

export const ownBranch = (a: Placed): string => (a.worktree && a.branch && a.branch !== `worktree-${a.worktree}` ? a.branch : '')
