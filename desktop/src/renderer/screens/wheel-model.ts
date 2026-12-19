import { TALLIED, type Tallied, type Tally, noTally, topOf } from '../../../../backend/services/monitors/tally.ts'
import type { Check } from './event-history.ts'

const SHOWN: readonly Tallied[] = ['passed', 'running', 'failed', 'manual', 'canceled', 'waiting']
const FILL: Record<Tallied, string> = { passed: 'var(--green)', failed: 'var(--red)', running: 'var(--blue)', manual: 'var(--peach)', waiting: 'var(--surface2)', canceled: 'var(--overlay0)' }
const INK: Record<Tallied, string> = { ...FILL, waiting: 'var(--subtext0)', canceled: 'var(--subtext0)' }
const WORD: Record<Tallied, string> = { passed: 'passed', failed: 'failed', running: 'running', manual: 'waiting for you', waiting: 'not started', canceled: 'canceled' }
const LEAST = 46
const GAP = 14

const totalOf = (t: Tally): number => TALLIED.reduce((n, s) => n + t[s], 0)
export type Arc = { state: Tallied; from: number; to: number }

export function arcsOf(t: Tally): Arc[] {
  const on = SHOWN.filter(s => t[s] > 0)
  const total = totalOf(t)
  const sizes = on.map(s => Math.max(LEAST, (t[s] / total) * 360))
  const sum = sizes.reduce((a, b) => a + b, 0)
  const gap = on.length > 1 ? GAP : 0
  let at = 0
  return on.map((state, i) => {
    const from = at
    at += (sizes[i] / sum) * 360
    return { state, from, to: at - gap }
  })
}

function paint(arcs: readonly Arc[], isOn: (s: Tallied) => boolean): string {
  const stops = arcs.flatMap((a, i) => [`${isOn(a.state) ? FILL[a.state] : 'transparent'} ${a.from}deg ${a.to}deg`, `transparent ${a.to}deg ${arcs[i + 1]?.from ?? 360}deg`])
  return `conic-gradient(${stops.join(', ')})`
}

export type WheelLook = { still: string; live: string | null; text: string; tip: string; color: string }
export function wheelOf(t: Tally): WheelLook | null {
  const top = topOf(t)
  if (!top) return null
  const arcs = arcsOf(t)
  return {
    still: paint(arcs, s => s !== 'running'),
    live: t.running ? paint(arcs, s => s === 'running') : null,
    text: `${t.passed}/${totalOf(t)}`,
    tip: arcs.map(a => `${t[a.state]} ${WORD[a.state]}`).join(', '),
    color: INK[top],
  }
}

export type Said = { state: Tallied; text: string; color: string }
export function statusOf(t: Tally, gate = ''): Said {
  const state = topOf(t) ?? 'waiting'
  const n = t[state]
  const name = (state === 'manual' && gate) || t.job || 'a job'
  const who = n > 1 ? `${name} and ${n - 1} more` : name
  const text: Record<Tallied, string> = {
    failed: `${who} failed`,
    manual: `${who} ${n > 1 ? 'wait' : 'waits'} for you`,
    running: n > 1 ? `${n} jobs running` : `${name} running`,
    canceled: 'canceled',
    waiting: n ? 'queued' : 'waiting for it to start',
    passed: 'All passed',
  }
  return { state, text: text[state], color: INK[state] }
}

type PrChecks = { state: string; job?: string; done?: number; total?: number; tally?: Tally }
export function tallyOfPr(p: PrChecks): Tally | null {
  if (p.tally) return p.tally
  const { done = 0, total = 0, job = '' } = p
  if (p.state === 'none' || (!total && p.state !== 'pending')) return null
  const rest = Math.max(0, total - done)
  const t = { ...noTally(), job }
  if (p.state === 'passed') return { ...t, passed: total }
  if (p.state === 'failed') return { ...t, failed: 1, passed: Math.max(0, done - 1), running: rest }
  if (p.state === 'manual') return { ...t, manual: 1, passed: done, waiting: Math.max(0, rest - 1) }
  if (p.state === 'running') return { ...t, running: Math.max(1, rest), passed: Math.min(done, total - 1) }
  if (p.state === 'canceled') return { ...t, canceled: total }
  return { ...t, waiting: Math.max(1, rest), passed: done }
}

const MARK: Record<Check['mark'], Tallied> = { '✓': 'passed', '✗': 'failed', '⊘': 'canceled', '⏳': 'running', '⏸': 'manual', '': 'waiting' }
export function tallyOfChecks(checks: readonly Check[]): Tally {
  const t = noTally()
  for (const c of checks) t[MARK[c.mark]]++
  const top = topOf(t)
  return { ...t, job: (top && top !== 'passed' && checks.find(c => MARK[c.mark] === top)?.name) || '' }
}

export function sumOf(all: readonly Tally[]): Tally {
  const t = noTally()
  for (const x of all) for (const s of TALLIED) t[s] += x[s]
  const top = topOf(t)
  return { ...t, job: (top && all.find(x => topOf(x) === top)?.job) || '' }
}
