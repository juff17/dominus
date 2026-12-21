import { isGitLab } from '../../../../backend/core/pr-label.ts'
import { type Look, STATE, Tone, lookOf } from '../states.ts'

const GLYPH: Record<string, string> = { push: '↑', open: '↑', reply: '↩', comment: '✎', general: '✎', jira: '✎', retry: '↻', manual: '▶', deploy: '▶', move: '⇢', notice: '!', follow: '◉' }
export const VERB: Record<string, string> = { push: 'Push', open: 'Push and open', reply: 'Post', comment: 'Post', general: 'Post', jira: 'Post', retry: 'Retry', manual: 'Run', deploy: 'Deploy', move: 'Move', worktree: 'Delete', follow: 'Watch' }
export const DOING: Record<string, string> = { push: 'Pushing…', open: 'Pushing…', reply: 'Posting…', comment: 'Posting…', general: 'Posting…', jira: 'Posting…', retry: 'Retrying…', manual: 'Running…', deploy: 'Deploying…', move: 'Moving…', worktree: 'Deleting…', follow: 'Starting…' }

export const HANDED = lookOf('↩', Tone.Info, 'Handed back')
export const lookOfApproval = (p: { kind: string; status: string }): Look => (p.status === 'failed' ? STATE.failed : lookOf(GLYPH[p.kind] ?? STATE.needs.glyph, Tone.Warn, STATE.needs.name))

export const drafts = new Map<string, string>()

export function shotsLabel(p: { kind: string; pr: { forge?: string } | null }): string {
  if (p.kind === 'jira') return 'Screenshots it will attach'
  if (p.kind !== 'general') return 'Screenshots'
  return isGitLab(p.pr?.forge) ? 'Screenshots it will attach' : 'Screenshots only you see, GitHub takes text only'
}
