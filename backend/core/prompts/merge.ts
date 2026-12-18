export const Merge = { Ask: 'ask', Never: 'never', Pr: 'pr' } as const
export type Merge = (typeof Merge)[keyof typeof Merge]
export const MERGES: readonly Merge[] = Object.values(Merge)

const LINES: Record<Merge, string> = {
  ask: "When the work is ready, commit it in the worktree and ask the user whether to merge it; never merge unasked. After it's merged, ask the user whether to remove the worktree; never remove it unasked.",
  never: 'When the work is ready, commit it in the worktree and tell the user; never merge it, the user merges it. Never remove the worktree.',
  pr: 'When the work is ready, commit it in the worktree, propose opening a PR for its branch with the dominus MCP tool propose_open, then tell the user. Never merge it into main yourself, and never remove the worktree.',
}

export const mergeLine = (merge: Merge): string => LINES[merge]
