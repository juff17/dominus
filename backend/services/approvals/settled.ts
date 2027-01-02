import { num, rec, str } from '../../core/json.ts'
import { t } from '../../core/text.ts'
import type { HistoryEntry, Stored } from './types.ts'

const SETTLED_KEEP_MS = 7 * 24 * 3600_000
const RUNS: ReadonlySet<string> = new Set(['retry', 'manual', 'deploy'])
const ONCE: ReadonlySet<string> = new Set(['reply', 'comment', 'general', 'resolve', 'jira', ...RUNS])

const placeOf = (key: unknown): string => str(key).replace(/^(general|comment:.*):[0-9a-f]{12}$/, '$1')

export function historyEntry(p: Stored, at: number): HistoryEntry {
  const job = rec(p.job)
  const r = rec(p.result)
  return {
    at,
    pr: p.pr?.key,
    kind: p.kind,
    job: job.id ?? null,
    name: job.name ?? null,
    ok: Boolean(r.ok),
    auto: Boolean(r.auto),
    claude_session: String(p.claude_session ?? ''),
    place: placeOf(p.key),
    isUnsure: Boolean(r.isCutOff || r.isForUser),
  }
}

export const maybeText = (kind: string): string => t(RUNS.has(kind) ? 'approvals.maybeRan' : 'approvals.maybePosted')

export function mayBeSent(p: Stored, history: readonly HistoryEntry[]): boolean {
  if (!ONCE.has(p.kind)) return false
  const tries = history.filter(h => h.kind === p.kind && h.pr === p.pr?.key && h.place === placeOf(p.key))
  return tries.findLast(h => h.ok || h.isUnsure)?.isUnsure === true
}

export function isLongSettled(p: Stored, now: number): boolean {
  const r = rec(p.result)
  const isOver = p.status === 'done' || p.status === 'rejected' || (p.status === 'failed' && r.isFinal === true)
  return isOver && now - (num(r.at) || p.at) > SETTLED_KEEP_MS
}

export const sameThing = (old: Stored, p: Stored): boolean => old.pr?.key === p.pr.key && (old.key === p.key || (old.key === `jira:${old.session}` && p.key === `jira:${p.session}`))
