import { named } from '../../../../backend/core/pr-label.ts'
import { shotsWord } from '../../../../backend/core/video.ts'
import { type ProposalSummary, isStillFree } from '../api.ts'
import type { Mark } from '../marks.ts'
import { type Look, STATE, Tone, lookOf } from '../states.ts'
import type { Pasted } from '../ui.tsx'
import { keptBy } from '../unsent.ts'

const GLYPH: Record<string, Mark> = { push: '↑', open: '↑', reply: '↩', comment: '✎', general: '✎', delete: '✕', resolve: '✓', jira: '✎', retry: '↻', manual: '▶', deploy: '▶', move: '⇢', notice: '▲', follow: '◉' }
export const VERB: Record<string, string> = { push: 'Push', open: 'Push and open', reply: 'Post', comment: 'Post', general: 'Post', delete: 'Delete', resolve: 'Reply and resolve', jira: 'Post', retry: 'Retry', manual: 'Run', deploy: 'Deploy', move: 'Move', worktree: 'Delete', follow: 'Watch' }
const DOING: Record<string, string> = { push: 'Pushing…', open: 'Pushing…', reply: 'Posting…', comment: 'Posting…', general: 'Posting…', delete: 'Deleting…', resolve: 'Resolving…', jira: 'Posting…', retry: 'Retrying…', manual: 'Running…', deploy: 'Deploying…', move: 'Moving…', worktree: 'Deleting…', follow: 'Starting…' }

export const doingOf = (p: { kind: string }): string => DOING[p.kind] ?? 'Approving…'

export const HANDED = lookOf('↩', Tone.Info, 'Handed back')
export const handedWord = (p: { isUntold?: true }): string => (p.isUntold ? 'its session wasn’t told' : 'its session does it now')
export function handedGroups<P extends { isUntold?: true }>(handed: readonly P[]): { name: string; items: P[] }[] {
  return [...Map.groupBy(handed, handedWord)].map(([name, items]) => ({ name, items })).sort((a, b) => Number(Boolean(b.items[0].isUntold)) - Number(Boolean(a.items[0].isUntold)))
}
const SENDING = lookOf(STATE.working.glyph, Tone.Quiet, 'Being sent')
export const hasFailed = (p: { status: string; isRunning?: boolean }): boolean => p.status === 'failed' && !p.isRunning
export const lookOfApproval = (p: { kind: string; status: string; isRunning?: boolean }): Look => (p.isRunning ? SENDING : hasFailed(p) ? STATE.failed : lookOf(GLYPH[p.kind] ?? STATE.needs.glyph, Tone.Warn, STATE.needs.name))

type Said = Pick<ProposalSummary, 'kind' | 'title' | 'headline'> & Partial<Pick<ProposalSummary, 'about' | 'work'>>
export const aboutOf = (p: Said): string => named(p.about?.ref ?? '', p.about?.title ?? '') || p.title
export function actionOf(p: Said): { action: string; detail: string } {
  if (!p.headline) return { action: p.title, detail: '' }
  const { action, detail } = p.headline
  return { action, detail: p.kind !== 'open' ? detail : p.work?.base ? `into ${p.work.base}` : '' }
}
export const actionLine = (p: Said): string => {
  const { action, detail } = actionOf(p)
  return [action, detail].filter(Boolean).join(' · ')
}
export const nameOfApproval = (p: Said): string => [...new Set([aboutOf(p), actionOf(p).action])].join(' · ')
export const isOffItsWork = (p: Pick<ProposalSummary, 'kind'>): boolean => p.kind === 'jira'
export const rowTop = (p: Said): string => (isOffItsWork(p) ? aboutOf(p) : p.headline ? [p.headline.action, p.headline.detail].filter(Boolean).join(' · ') : p.title)

const waits = (id: string): boolean => isStillFree({ id })
const EDIT = 'sending your edit'
export const drafts = keptBy<string>(EDIT, (_, id) => waits(id))
export const pictures = keptBy<{ added: readonly Pasted[]; removed: readonly string[] }>(EDIT, ({ added }, id) => added.length > 0 && waits(id))

export type Choices = { drop: ReadonlySet<string>; skipping: boolean | null }
export const choices = keptBy<Choices>('using what you picked for an approval', ({ drop, skipping }, id) => (drop.size > 0 || skipping !== null) && waits(id))

export function typedInto(id: string): { body?: string; images?: string[]; dropImages?: string[] } {
  const body = drafts.get(id)
  const { added, removed } = pictures.get(id) ?? { added: [], removed: [] }
  return { ...(body === undefined ? {} : { body }), ...(added.length ? { images: added.map(x => x.path) } : {}), ...(removed.length ? { dropImages: [...removed] } : {}) }
}

export function forgetTyped(id: string): void {
  drafts.delete(id)
  pictures.delete(id)
  choices.delete(id)
}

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

export function shotsLabel(p: { isShownOnly: boolean; images: readonly string[] }, isSkipping = false): string {
  const what = shotsWord(p.images)
  if (isSkipping) return `${what} only you see`
  return p.isShownOnly ? `${what} only you see, GitHub takes none from you here` : `${what} it will attach`
}
