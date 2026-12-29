import { TALLIED, type Tallied, type Tally, noTally, topOf } from '../../../../backend/services/monitors/tally.ts'
import { Tone, colorOf } from '../states.ts'
import type { Check } from './event-history.ts'

const SHOWN: readonly Tallied[] = ['passed', 'running', 'failed', 'manual', 'canceled', 'waiting']
const INK: Record<Tallied, Tone> = { passed: Tone.Ok, failed: Tone.Danger, running: Tone.Info, manual: Tone.Warn, waiting: Tone.Quiet, canceled: Tone.Quiet }
const FILL: Record<Tallied, string> = { passed: colorOf(INK.passed), failed: colorOf(INK.failed), running: colorOf(INK.running), manual: colorOf(INK.manual), waiting: 'var(--border-strong)', canceled: 'var(--faint)' }
const WORD: Record<Tallied, string> = { passed: 'passed', failed: 'failed', running: 'running', manual: 'waits for you', waiting: 'not started', canceled: 'canceled' }
const wordOf = (s: Tallied, n: number): string => (s === 'manual' && n > 1 ? 'wait for you' : WORD[s])
const LEAST = 52
const GAP = 31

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

export const WHEEL = { size: 20, radius: 8.5, stroke: 2.5 }
const spot = (deg: number): string => {
  const turn = ((deg - 90) * Math.PI) / 180
  const middle = WHEEL.size / 2
  return `${(middle + WHEEL.radius * Math.cos(turn)).toFixed(3)} ${(middle + WHEEL.radius * Math.sin(turn)).toFixed(3)}`
}
function pathOf({ from, to }: Arc): string {
  const half = (from + to) / 2
  const r = `${WHEEL.radius} ${WHEEL.radius} 0 0 1`
  return `M${spot(from)}A${r} ${spot(half)}A${r} ${spot(to)}`
}

export type WheelLook = { arcs: { path: string; color: string; isLive: boolean }[]; text: string; tip: string; tone: Tone }
export function wheelOf(t: Tally): WheelLook | null {
  const top = topOf(t)
  if (!top) return null
  const arcs = arcsOf(t)
  return {
    arcs: arcs.map(a => ({ path: pathOf(a), color: FILL[a.state], isLive: a.state === 'running' })),
    text: `${t.passed}/${totalOf(t)}`,
    tip: arcs.map(a => `${t[a.state]} ${wordOf(a.state, t[a.state])}`).join(', '),
    tone: INK[top],
  }
}

export type Said = { state: Tallied; text: string; tone: Tone }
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
    waiting: 'queued',
    passed: 'All passed',
  }
  return { state, text: text[state], tone: INK[state] }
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
