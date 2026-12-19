export const GLYPH: Record<string, string> = { push: '↑', open: '↑', reply: '↩', comment: '✎', general: '✎', jira: '✎', retry: '↻', manual: '▶', deploy: '▶', move: '⇢', notice: '!', follow: '◉' }
export const VERB: Record<string, string> = { push: 'Push', open: 'Push and open', reply: 'Post', comment: 'Post', general: 'Post', jira: 'Post', retry: 'Retry', manual: 'Run', deploy: 'Deploy', move: 'Move', worktree: 'Delete', follow: 'Watch' }

export const drafts = new Map<string, string>()
