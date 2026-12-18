import { ROLE_NAME, type Role } from './ticket-model.ts'

type PipeState = 'passed' | 'failed' | 'running' | 'pending' | 'manual' | 'canceled' | 'none'
export type TicketPr = {
  url: string
  ref: string
  repo: string
  title: string
  state: 'open' | 'merged' | 'closed'
  at: number
  isDraft: boolean
  isLive: boolean
  pipeline: { state: PipeState; job: string; done: number; total: number } | null
  reviews: { approvedBy: string[]; required: number; changes: boolean } | null
  behind: number | null
  hasConflict: boolean
  monitors: { key: string; kind: string; state: string }[]
}
export type Ended = { id: string; how: 'finished' | 'closed' | 'failed'; at: number; branch: string; hasFolder: boolean }
export type Line = { text: string; color: string; role?: Role }

const C = { open: 'var(--patina)', bad: 'var(--red)', ask: 'var(--peach)', run: 'var(--sapphire)', warn: 'var(--yellow)', merged: 'var(--mauve)', done: 'var(--green)', sub: 'var(--subtext0)' }

export function approvals(r: NonNullable<TicketPr['reviews']>): string {
  const n = r.approvedBy.length
  if (r.required) return `${n} of ${r.required} approved`
  return n ? `${n} approval${n > 1 ? 's' : ''}` : 'no approvals yet'
}

export function prLine(pr: TicketPr): Line {
  const at = `⑂ ${pr.ref}`
  if (pr.state === 'merged') return { text: `${at} merged`, color: C.merged }
  if (pr.state === 'closed') return { text: `⊘ ${pr.ref} closed, not merged`, color: C.sub }
  const p = pr.pipeline
  const r = pr.reviews
  if (!pr.isLive) return { text: `${at} open`, color: C.open }
  if (p?.state === 'failed') return { text: `${at} · ✗ ${p.job || 'checks'} failed`, color: C.bad }
  if (r?.changes) return { text: `${at} · changes asked`, color: C.ask }
  if (pr.hasConflict) return { text: `${at} · ⚠ conflicts`, color: C.warn }
  if (p?.state === 'running' || p?.state === 'pending') return { text: `${at} · ◌ checks${p.total ? ` ${p.done} of ${p.total}` : ` ${p.state}`}`, color: C.run }
  if (p?.state === 'manual') return { text: `${at} · ▶ manual job waits`, color: C.ask }
  if (pr.behind !== null) return { text: `${at} · ↓ ${pr.behind ? `${pr.behind} ` : ''}behind`, color: C.warn }
  if (pr.isDraft) return { text: `${at} · draft`, color: C.sub }
  const checks = p?.state === 'passed' ? ' · ✓ checks' : ''
  return { text: `${at}${checks} · ${r ? approvals(r) : 'open'}`, color: C.open }
}

export function lastEnded(ended: Partial<Record<Role, Ended>>): [Role, Ended] | undefined {
  const all = (Object.entries(ended) as [Role, Ended][]).filter(([, e]) => e)
  return all.sort(([ra, a], [rb, b]) => b.at - a.at || (ra === 'work' ? -1 : rb === 'work' ? 1 : 0))[0]
}

const HOW: Record<Ended['how'], { glyph: string; word: string; color: string }> = {
  finished: { glyph: '✓', word: 'finished', color: C.done },
  closed: { glyph: '○', word: 'closed', color: C.sub },
  failed: { glyph: '✗', word: 'failed', color: C.bad },
}

export const howOf = (e: Ended) => HOW[e.how]

export function endedLine(role: Role, e: Ended, ago: (at: number) => string): Line {
  const h = HOW[e.how]
  return { text: `${h.glyph} ${ROLE_NAME[role]} ${h.word}${e.at ? ` ${ago(e.at)} ago` : ''}`, color: h.color }
}

export function checksText(p: NonNullable<TicketPr['pipeline']>): Line {
  const of = p.total ? ` · ${p.done} of ${p.total}` : ''
  if (p.state === 'passed') return { text: `✓ passed${of}`, color: C.done }
  if (p.state === 'failed') return { text: `✗ failed${p.job ? `: ${p.job}` : ''}`, color: C.bad }
  if (p.state === 'running' || p.state === 'pending') return { text: `◌ ${p.state}${of}`, color: C.run }
  if (p.state === 'manual') return { text: `▶ a manual job waits${p.job ? `: ${p.job}` : ''}`, color: C.ask }
  if (p.state === 'canceled') return { text: 'canceled', color: C.sub }
  return { text: 'none', color: C.sub }
}

export function branchText(pr: TicketPr): Line {
  if (pr.hasConflict) return { text: '⚠ conflicts', color: C.bad }
  if (pr.behind !== null) return { text: pr.behind ? `${pr.behind} behind` : 'behind', color: C.warn }
  return { text: 'up to date', color: C.sub }
}

export const MONITOR_NAME: Record<string, string> = { pr: 'PR babysit', pipe: 'Pipeline watch', logs: 'Log watcher' }
