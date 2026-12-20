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
export type Line = { text: string; color: string; role?: Role }

const C = { open: 'var(--accent)', bad: 'var(--danger)', ask: 'var(--warn)', run: 'var(--info)', behind: 'var(--caution)', merged: 'var(--merged)', done: 'var(--ok)', sub: 'var(--sub)' }

export function approvals(r: NonNullable<TicketPr['reviews']>): string {
  const n = r.approvedBy.length
  if (r.required) return `${n} of ${r.required} approved`
  return n ? `${n} approval${n > 1 ? 's' : ''}` : 'no approvals yet'
}

export function prLine(pr: TicketPr): Line {
  const at = pr.ref
  if (pr.state === PrState.Merged) return { text: `${at} merged`, color: C.merged }
  if (pr.state === PrState.Closed) return { text: `${at} closed, not merged`, color: C.sub }
  const p = pr.pipeline
  const r = pr.reviews
  if (!pr.isLive) return { text: `${at} open`, color: C.open }
  if (p?.state === PipeState.Failed) return { text: `${at} · ✗ ${p.job || 'checks'} failed`, color: C.bad }
  if (r?.changes) return { text: `${at} · changes asked`, color: C.ask }
  if (pr.hasConflict) return { text: `${at} · ⚠ conflicts`, color: C.bad }
  if (p?.state === PipeState.Running || p?.state === PipeState.Pending) return { text: `${at} · ✻ checks${p.total ? ` ${p.done} of ${p.total}` : ` ${p.state === PipeState.Pending ? 'queued' : p.state}`}`, color: C.run }
  if (p?.state === PipeState.Manual) return { text: `${at} · ▶ manual job waits`, color: C.ask }
  if (pr.behind !== null) return { text: `${at} · ↓ ${pr.behind ? `${pr.behind} ` : ''}behind`, color: C.behind }
  if (pr.isDraft) return { text: `${at} · draft`, color: C.sub }
  const checks = p?.state === PipeState.Passed ? ' · ✓ checks' : ''
  return { text: `${at}${checks} · ${r ? approvals(r) : 'open'}`, color: checks ? C.done : C.open }
}

export function lastEnded(ended: Partial<Record<Role, Ended>>): [Role, Ended] | undefined {
  const all = (Object.entries(ended) as [Role, Ended][]).filter(([, e]) => e)
  return all.sort(([ra, a], [rb, b]) => b.at - a.at || (ra === Role.Work ? -1 : rb === Role.Work ? 1 : 0))[0]
}

const HOW: Record<Ended['how'], { glyph: string; word: string; color: string }> = {
  finished: { glyph: '✓', word: 'finished', color: C.done },
  closed: { glyph: '■', word: 'closed', color: C.sub },
  failed: { glyph: '✗', word: 'failed', color: C.bad },
}

export const howOf = (e: Ended) => HOW[e.how]

export function endedLine(role: Role, e: Ended, ago: (at: number) => string): Line {
  const h = HOW[e.how]
  return { text: `${h.glyph} ${ROLE_NAME[role]} ${h.word}${e.at ? ` ${ago(e.at)} ago` : ''}`, color: h.color }
}

export function checksText(p: NonNullable<TicketPr['pipeline']>): Line {
  const of = p.total ? ` · ${p.done} of ${p.total}` : ''
  if (p.state === PipeState.Passed) return { text: `✓ passed${of}`, color: C.done }
  if (p.state === PipeState.Failed) return { text: `✗ failed${p.job ? `: ${p.job}` : ''}`, color: C.bad }
  if (p.state === PipeState.Running || p.state === PipeState.Pending) return { text: `✻ ${p.state === PipeState.Pending ? 'queued' : p.state}${of}`, color: C.run }
  if (p.state === PipeState.Manual) return { text: `▶ a manual job waits${p.job ? `: ${p.job}` : ''}`, color: C.ask }
  if (p.state === PipeState.Canceled) return { text: 'canceled', color: C.sub }
  return { text: 'none', color: C.sub }
}

export function branchText(pr: TicketPr): Line {
  if (pr.hasConflict) return { text: '⚠ conflicts', color: C.bad }
  if (pr.behind !== null) return { text: pr.behind ? `${pr.behind} behind` : 'behind', color: C.behind }
  return { text: 'up to date', color: C.sub }
}

export const MONITOR_NAME: Record<string, string> = { pr: 'PR babysit', pipe: 'Pipeline watch', logs: 'Log watcher' }

export type TicketDetails = {
  description: string
  components: string[]
  labels: string[]
  reporter: string
  links: { how: string; key: string; title: string; url: string; status: string; isDone: boolean }[]
  comments: { id: string; by: string; at: number; body: string }[] | null
  commentCount: number
}

export const nextRole = (hasRun: (role: Role) => boolean): Role | undefined => {
  const order = [Role.Work, Role.Review, Role.Test]
  const last = order.findLastIndex(hasRun)
  return order[last + 1]
}

export function saidBy(a: { state: string; recap?: string; last?: { who: 'you' | 'agent'; text: string } }): string {
  const last = a.last?.who === 'agent' ? a.last.text : ''
  return a.state === 'needs' ? last || (a.recap ?? '') : a.recap || last
}
