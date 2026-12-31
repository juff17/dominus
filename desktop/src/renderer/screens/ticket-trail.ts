import { ShownKind, type TicketField } from '../../../../backend/services/tickets/ticket-field.ts'
import type { Mark } from '../marks.ts'
import { Tone } from '../states.ts'
import { ROLE_NAME, Role } from './ticket-model.ts'

const PipeState = { Passed: 'passed', Failed: 'failed', Running: 'running', Pending: 'pending', Manual: 'manual', Canceled: 'canceled', None: 'none' } as const
type PipeState = (typeof PipeState)[keyof typeof PipeState]
export const PrState = { Open: 'open', Merged: 'merged', Closed: 'closed' } as const
export type PrState = (typeof PrState)[keyof typeof PrState]
export type TicketPr = {
  url: string
  ref: string
  repo: string
  title: string
  state: PrState
  at: number
  isDraft: boolean
  isLive: boolean
  pipeline: { state: PipeState; job: string; done: number; total: number } | null
  reviews: { approvedBy: string[]; required: number; changes: boolean } | null
  behind: number | null
  hasConflict: boolean
  monitors: { key: string; kind: string; state: string }[]
}
const How = { Finished: 'finished', Closed: 'closed', Failed: 'failed' } as const
type How = (typeof How)[keyof typeof How]
export type Ended = { id: string; how: How; at: number; branch: string; hasFolder: boolean }
export type Line = { text: string; tone: Tone; role?: Role; icon?: string }

export function approvals(r: NonNullable<TicketPr['reviews']>): string {
  const n = r.approvedBy.length
  if (r.required) return `${n} of ${r.required} approved`
  return n ? `${n} approval${n > 1 ? 's' : ''}` : 'no approvals yet'
}

export function prLine(pr: TicketPr): Line {
  const at = pr.ref
  if (pr.state === PrState.Merged) return { text: `${at} merged`, tone: Tone.Merged }
  if (pr.state === PrState.Closed) return { text: `${at} closed, not merged`, tone: Tone.Quiet }
  const p = pr.pipeline
  const r = pr.reviews
  if (!pr.isLive) return { text: `${at} open`, tone: Tone.Ok }
  if (p?.state === PipeState.Failed) return { text: `${at} · ✗ ${p.job || 'checks'} failed`, tone: Tone.Danger }
  if (r?.changes) return { text: `${at} · changes asked`, tone: Tone.Warn }
  if (pr.hasConflict) return { text: `${at} · ⚠ conflicts`, tone: Tone.Danger }
  if (p?.state === PipeState.Pending) return { text: `${at} · ○ checks ${p.total ? `${p.done} of ${p.total}` : 'queued'}`, tone: Tone.Info }
  if (p?.state === PipeState.Running) return { text: `${at} · ✻ checks ${p.total ? `${p.done} of ${p.total}` : p.state}`, tone: Tone.Info }
  if (p?.state === PipeState.Manual) return { text: `${at} · ▶ manual job waits`, tone: Tone.Warn }
  if (pr.behind !== null) return { text: `${at} · ↓ ${pr.behind ? `${pr.behind} ` : ''}behind`, tone: Tone.Caution }
  if (pr.isDraft) return { text: `${at} · draft`, tone: Tone.Quiet }
  const checks = p?.state === PipeState.Passed ? ' · ✓ checks' : ''
  return { text: `${at}${checks} · ${r ? approvals(r) : 'open'}`, tone: Tone.Ok }
}

export function lastEnded(ended: Partial<Record<Role, Ended>>): [Role, Ended] | undefined {
  const all = (Object.entries(ended) as [Role, Ended][]).filter(([, e]) => e)
  return all.sort(([ra, a], [rb, b]) => b.at - a.at || (ra === Role.Work ? -1 : rb === Role.Work ? 1 : 0))[0]
}

const HOW: Record<Ended['how'], { glyph: Mark; word: string; tone: Tone }> = {
  finished: { glyph: '✓', word: 'finished', tone: Tone.Ok },
  closed: { glyph: '■', word: 'closed', tone: Tone.Quiet },
  failed: { glyph: '✗', word: 'failed', tone: Tone.Danger },
}

export const howOf = (e: Ended) => HOW[e.how]

export function endedLine(role: Role, e: Ended, ago: (at: number) => string): Line {
  const h = HOW[e.how]
  return { text: `${h.glyph} ${ROLE_NAME[role]} ${h.word}${e.at ? ` ${ago(e.at)} ago` : ''}`, tone: h.tone }
}

export function checksText(p: NonNullable<TicketPr['pipeline']>): Line {
  const of = p.total ? ` · ${p.done} of ${p.total}` : ''
  if (p.state === PipeState.Passed) return { text: `✓ passed${of}`, tone: Tone.Ok }
  if (p.state === PipeState.Failed) return { text: `✗ failed${p.job ? `: ${p.job}` : ''}`, tone: Tone.Danger }
  if (p.state === PipeState.Pending) return { text: `○ queued${of}`, tone: Tone.Info }
  if (p.state === PipeState.Running) return { text: `✻ ${p.state}${of}`, tone: Tone.Info }
  if (p.state === PipeState.Manual) return { text: `▶ a manual job waits${p.job ? `: ${p.job}` : ''}`, tone: Tone.Warn }
  if (p.state === PipeState.Canceled) return { text: 'canceled', tone: Tone.Quiet }
  return { text: 'none', tone: Tone.Quiet }
}

export function branchText(pr: TicketPr): Line {
  if (pr.hasConflict) return { text: '⚠ conflicts', tone: Tone.Danger }
  if (pr.behind !== null) return { text: pr.behind ? `${pr.behind} behind` : 'behind', tone: Tone.Caution }
  return { text: 'up to date', tone: Tone.Quiet }
}

export const MONITOR_NAME: Record<string, string> = { pr: 'PR babysit', pipe: 'Pipeline watch', logs: 'Log watcher' }

export type TicketDetails = {
  description: string
  components: string[]
  labels: string[]
  reporter: string
  fields: TicketField[]
  links: { how: string; key: string; type: string; typeIcon?: string; title: string; url: string; status: string; isDone: boolean }[]
  comments: { id: string; by: string; at: number; body: string }[] | null
  commentCount: number
}

export function fieldDate(f: Pick<TicketField, 'kind' | 'value'>, locale?: string): string {
  const at = new Date(f.kind === ShownKind.Date ? `${f.value}T00:00` : f.value)
  if (Number.isNaN(at.getTime())) return f.value
  return f.kind === ShownKind.Date ? at.toLocaleDateString(locale, { dateStyle: 'medium' }) : at.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
}

export const nextRole = (hasRun: (role: Role) => boolean): Role | undefined => {
  const order = [Role.Work, Role.Review]
  const last = order.findLastIndex(hasRun)
  return order[last + 1]
}

export function saidBy(a: { state: string; recap?: string; last?: { who: 'you' | 'agent'; text: string } }): string {
  const last = a.last?.who === 'agent' ? a.last.text : ''
  return a.state === 'needs' ? last || (a.recap ?? '') : a.recap || last
}
