import type { Mark } from '../icons.tsx'
import { type Look, STATE, Tone, lookOf } from '../states.ts'

const GLYPH: Record<string, Mark> = { push: '↑', open: '↑', reply: '↩', comment: '✎', general: '✎', delete: '✕', resolve: '✓', jira: '✎', retry: '↻', manual: '▶', deploy: '▶', move: '⇢', notice: '▲', follow: '◉' }
export const VERB: Record<string, string> = { push: 'Push', open: 'Push and open', reply: 'Post', comment: 'Post', general: 'Post', delete: 'Delete', resolve: 'Reply and resolve', jira: 'Post', retry: 'Retry', manual: 'Run', deploy: 'Deploy', move: 'Move', worktree: 'Delete', follow: 'Watch' }
export const DOING: Record<string, string> = { push: 'Pushing…', open: 'Pushing…', reply: 'Posting…', comment: 'Posting…', general: 'Posting…', delete: 'Deleting…', resolve: 'Resolving…', jira: 'Posting…', retry: 'Retrying…', manual: 'Running…', deploy: 'Deploying…', move: 'Moving…', worktree: 'Deleting…', follow: 'Starting…' }

export const HANDED = lookOf('↩', Tone.Info, 'Handed back')
export const lookOfApproval = (p: { kind: string; status: string }): Look => (p.status === 'failed' ? STATE.failed : lookOf(GLYPH[p.kind] ?? STATE.needs.glyph, Tone.Warn, STATE.needs.name))

export const drafts = new Map<string, string>()

const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

export function withPasted(body: string, [start, end]: readonly [number, number], paths: readonly string[]): string {
  const refs = paths.map(p => `![](${fileName(p)})`).join('\n')
  const gap = start > 0 && body[start - 1] !== '\n' ? '\n' : ''
  return `${body.slice(0, start)}${gap}${refs}${body.slice(end)}`
}

export function withoutPasted(body: string, path: string): string {
  const name = fileName(path).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return body.replace(new RegExp(`!\\[[^\\]]*\\]\\(${name}\\)\\n?`, 'g'), '')
}

const PASTES = new Set(['comment', 'general', 'reply'])
export const takesPaste = (p: { kind: string; isEditable: boolean; isShownOnly: boolean; status: string }): boolean => p.isEditable && PASTES.has(p.kind) && !p.isShownOnly && (p.status === 'pending' || p.status === 'failed')

const SKIPS_SHOTS = new Set(['open', 'push'])
export const maySkipShots = (p: { kind: string; isShownOnly: boolean; images: readonly string[]; status: string }): boolean => SKIPS_SHOTS.has(p.kind) && p.images.length > 0 && !p.isShownOnly && (p.status === 'pending' || p.status === 'failed')

export function shotsLabel(p: { isShownOnly: boolean }, isSkipping = false): string {
  if (isSkipping) return 'Screenshots only you see'
  return p.isShownOnly ? 'Screenshots only you see, GitHub takes none from you here' : 'Screenshots it will attach'
}
