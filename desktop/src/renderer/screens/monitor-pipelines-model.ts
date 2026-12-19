import type { MonitorEvent, MonitorRun } from '../api.ts'
import { type Check, checkText, eventText, progressOf } from './event-history.ts'

type PipeCheck = Check & { url: string }
export type Pipe = { key: string; name: string; sha: string; at: number; checks: PipeCheck[] }
export type PipeStatus = { state: 'passed' | 'failed' | 'running' | 'manual' | 'canceled' | 'pending'; text: string }

type Draft = { key: string; name: string; sha: string; at: number; checks: Check[]; urls: Map<string, string> }

const PR = 'PR checks'
const SHA = '([0-9a-f]{7,64})'
const HEAD = new RegExp(`, head ${SHA}`)
const MOVED = new RegExp(`^head moved to ${SHA}`)
const ALONE = new RegExp(`^(?:attached|resumed) \\S+ "(.*)" on (\\S*) at ${SHA},`)
const AGAIN = new RegExp(`, merged, watching (\\S+) at ${SHA} after the merge`)
const AFTER = new RegExp(`^following (\\S+) for ${SHA}`)
const FOR = new RegExp(` for ${SHA}(?:$|[ ,])`)
const JOB = /^(.*?)(?: \((?:allowed to fail|optional)\))? (?:is waiting for .*? )?id=\S+ (https?:\/\/\S+)/
const REPORTS: ReadonlySet<string> = new Set(['stage', 'pipeline', 'failed', 'manual', 'stuck', 'watch', 'superseded', 'stopped'])

const isSame = (a: string, b: string): boolean => a.startsWith(b) || b.startsWith(a)
const draft = (key: string, name: string, sha: string, at: number): Draft => ({ key, name, sha, at, checks: [], urls: new Map() })
const groupOf = (job: string): string => job.match(/\(stage (.+)\)$/)?.[1] ?? job.split(' / ')[0]

function opened(text: string, tag: string, at: number): Draft | null {
  if (tag === 'after' || tag === 'watch') {
    const m = text.match(tag === 'after' ? AFTER : AGAIN)
    if (m) return draft('after', `${m[1]} after the merge`, m[2], at)
  }
  if (tag === 'watch') {
    const alone = text.match(ALONE)
    if (alone) return draft('alone', alone[2] ? `${alone[1]} on ${alone[2]}` : alone[1], alone[3], at)
  }
  const head = tag === 'watch' ? text.match(HEAD) : tag === 'push' ? text.match(MOVED) : null
  return head ? draft('pr', PR, head[1], at) : null
}

function told(p: Draft, e: MonitorEvent, text: string): void {
  const checks = progressOf(text)
  if (checks.length) p.checks = checks
  p.at = e.at
  const job = e.tag === 'failed' || e.tag === 'manual' ? checkText(text).match(JOB) : null
  if (job) p.urls.set(groupOf(job[1]), job[2])
}

export function pipelinesOf(history: readonly MonitorRun[], last: MonitorEvent | null): Pipe[] {
  const events = history.length ? history.flatMap(r => r.events) : last ? [last] : []
  const found = new Map<string, Draft>()
  let now: Draft | null = null
  const start = (d: Draft): void => {
    const had = found.get(d.key)
    if (had && isSame(had.sha, d.sha)) {
      now = had
      return
    }
    found.set(d.key, d)
    now = d
  }
  for (const e of events) {
    const text = eventText(e)
    const next = opened(text, e.tag, e.at)
    if (next) start(next)
    if (!REPORTS.has(e.tag)) continue
    const sha = checkText(text).match(FOR)?.[1] ?? ''
    if (!now || (sha && !isSame((now as Draft).sha, sha))) {
      if (!sha && !progressOf(text).length) continue
      start(draft('pr', PR, sha, e.at))
    }
    if (now) told(now, e, text)
  }
  return ['after', 'pr', 'alone'].flatMap(key => {
    const p = found.get(key)
    if (!p || (!p.checks.length && key !== 'after')) return []
    return [{ key: `${key}:${p.sha}`, name: p.name, sha: p.sha.slice(0, 8), at: p.at, checks: p.checks.map(c => ({ ...c, url: p.urls.get(c.name) ?? '' })) }]
  })
}

const named = (checks: readonly Check[], mark: Check['mark']): string => checks.filter(c => c.mark === mark).map(c => c.name).join(', ')

export function statusOf(checks: readonly Check[]): PipeStatus {
  if (!checks.length) return { state: 'pending', text: 'waiting for it to start' }
  const failed = named(checks, '✗')
  if (failed) return { state: 'failed', text: `${failed} failed` }
  const held = named(checks, '⏸')
  if (held) return { state: 'manual', text: `${held} waits for you` }
  const passed = checks.filter(c => c.mark === '✓').length
  if (checks.some(c => c.mark === '⏳' || c.mark === '')) return { state: 'running', text: `${passed} of ${checks.length} passed` }
  if (checks.some(c => c.mark === '⊘')) return { state: 'canceled', text: 'canceled' }
  return { state: 'passed', text: checks.length === 1 ? 'passed' : `all ${checks.length} passed` }
}

const MARK_STATE: Record<Check['mark'], PipeStatus['state']> = { '✓': 'passed', '✗': 'failed', '⊘': 'canceled', '⏳': 'running', '⏸': 'manual', '': 'pending' }
export const checkState = (c: Pick<Check, 'mark'>): PipeStatus['state'] => MARK_STATE[c.mark]
