export const MERGES = ['ask', 'never', 'pr'] as const
export type Merge = (typeof MERGES)[number]

const LINES: Record<Merge, string> = {
  ask: "When the work is ready, commit it in the worktree and ask me whether to merge it; never merge unasked. After it's merged, ask me whether to remove the worktree; never remove it unasked.",
  never: 'When the work is ready, commit it in the worktree and tell me; never merge it, I merge it myself. Never remove the worktree.',
  pr: 'When the work is ready, commit it in the worktree, propose opening a PR or MR for its branch with the dominus MCP tool propose_open, then tell me. Never merge it into main yourself, and never remove the worktree.',
}

export const mergeLine = (merge: Merge): string => LINES[merge]
