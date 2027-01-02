import { own } from '../../../../backend/core/own.ts'
import type { MonitorEvent, MonitorRun } from '../api.ts'
import { Tone } from '../states.ts'

export type EventRow = { kind: 'event'; key: string; at: number; tag: string; text: string } | { kind: 'run'; key: string; run: number; reason: string; at: number }

export const eventText = (e: MonitorEvent): string => e.line.replace(/^\[[^\]]*\]\s*/, '')

export function eventRows(history: readonly MonitorRun[], fallback: MonitorEvent | null = null): EventRow[] {
  const runs = history.length ? history : fallback ? [{ task: '', startedAt: fallback.at, ended: null, events: [fallback] }] : []
  const rows: EventRow[] = []
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i]
    if (i < runs.length - 1) rows.push({ kind: 'run', key: `run:${r.task}:${i}`, run: i + 1, reason: r.ended ? r.ended.reason || 'ended' : 'started', at: r.ended?.at ?? r.startedAt })
    for (let j = r.events.length - 1; j >= 0; j--) {
      const e = r.events[j]
      rows.push({ kind: 'event', key: `${r.task}:${i}:${j}`, at: e.at, tag: e.tag, text: eventText(e) })
    }
  }
  return rows
}

export const eventCount = (rows: readonly EventRow[]): number => rows.filter(r => r.kind === 'event').length

type Event = Extract<EventRow, { kind: 'event' }>
export type Mark = '✓' | '✗' | '⊘' | '⏳' | '⏸' | ''
export type Check = { name: string; mark: Mark }
export type CheckGroup = { kind: 'checks'; key: string; at: number; sha: string; checks: Check[]; events: Event[] }
export type EventItem = EventRow | CheckGroup

const CHECK = /^(.*?) ([✓✗⊘⏳⏸])(?: \(.*\))?$/u

export const checkText = (text: string): string => text.split(' | ')[0]

export function progressOf(text: string): Check[] {
  const at = text.indexOf(' | ')
  if (at < 0) return []
  return text
    .slice(at + 3)
    .split(' · ')
    .map(s => s.trim())
    .filter(Boolean)
    .map(s => {
      const m = s.match(CHECK)
      return m ? { name: m[1], mark: m[2] as Mark } : { name: s, mark: '' }
    })
}

const shaOf = (text: string): string => checkText(text).match(/ for ([0-9a-f]{7,40})$/)?.[1] ?? ''

export function foldChecks(rows: readonly EventRow[]): EventItem[] {
  const out: EventItem[] = []
  let i = 0
  while (i < rows.length) {
    const r = rows[i]
    if (r.kind !== 'event' || r.tag !== 'stage') {
      out.push(r)
      i++
      continue
    }
    const sha = shaOf(r.text)
    const group: Event[] = []
    while (i < rows.length) {
      const n = rows[i]
      if (n.kind !== 'event' || n.tag !== 'stage' || shaOf(n.text) !== sha) break
      group.push(n)
      i++
    }
    if (group.length === 1) out.push(r)
    else out.push({ kind: 'checks', key: '', at: r.at, sha, checks: progressOf(r.text), events: group })
  }
  const seen = new Map<string, number>()
  for (const g of out.toReversed()) {
    if (g.kind !== 'checks') continue
    const n = (seen.get(g.sha) ?? 0) + 1
    seen.set(g.sha, n)
    g.key = `checks:${g.sha}:${n}`
  }
  return out
}

const isShown = (r: EventItem): boolean => r.kind !== 'run'

export function pageOf(items: readonly EventItem[], shown: number): { visible: EventItem[]; left: number; total: number } {
  const total = items.filter(isShown).length
  const visible: EventItem[] = []
  let n = 0
  for (const r of items) {
    if (isShown(r) && ++n > shown) break
    visible.push(r)
  }
  while (visible.length && visible[visible.length - 1].kind === 'run') visible.pop()
  return { visible, left: Math.max(0, total - shown), total }
}

export function checksHead(checks: readonly Check[]): string {
  const failed = checks.filter(c => c.mark === '✗').map(c => c.name)
  if (failed.length) return `${failed.join(', ')} failed`
  if (checks.some(c => c.mark === '⏸')) return 'a job waits for you'
  if (checks.some(c => c.mark === '⏳' || c.mark === '')) return 'checks running'
  if (checks.some(c => c.mark === '⊘')) return 'checks canceled'
  return 'checks passed'
}

const TAG_TONE: Record<string, Tone> = {
  push: Tone.Info,
  merged: Tone.Merged,
  done: Tone.Ok,
  after: Tone.Info,
  failed: Tone.Danger,
  crash: Tone.Danger,
  error: Tone.Danger,
  comment: Tone.Warn,
  review: Tone.Warn,
  approval: Tone.Warn,
  behind: Tone.Caution,
  conflict: Tone.Danger,
  stuck: Tone.Warn,
  manual: Tone.Warn,
}

const resultTone = (text: string): Tone => (text.startsWith('failed ') ? Tone.Danger : text.startsWith('passed ') ? Tone.Ok : Tone.Quiet)

export const tagTone = (tag: string, text = ''): Tone => (tag === 'pipeline' ? resultTone(text) : (own(TAG_TONE, tag) ?? Tone.Quiet))

const TAG_LABEL: Record<string, string> = { stage: 'check' }

export const tagLabel = (tag: string): string => own(TAG_LABEL, tag) ?? tag
