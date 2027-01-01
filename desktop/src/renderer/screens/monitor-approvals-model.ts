import type { ProposalSummary, RunGroup } from '../api.ts'
import { plainText } from '../markdown.ts'
import { nextFree } from '../sends.ts'
import { actionLine, doingOf, hasFailed, isOffItsWork, rowTop } from './approval-look.ts'
import type { RunWork, Running } from './running-model.ts'

const APPROVAL = 'approval:'
export const approvalKey = (id: string): string => `${APPROVAL}${id}`
export const approvalOfKey = (key: string | undefined): string | null => (key?.startsWith(APPROVAL) ? key.slice(APPROVAL.length) : null)

const QUICK: ReadonlySet<string> = new Set(['reply', 'comment', 'general', 'jira', 'retry', 'manual', 'deploy'])
export const isQuick = (p: Pick<ProposalSummary, 'kind'>): boolean => QUICK.has(p.kind)

export type Waiting = { row: Running; p: ProposalSummary }

export const waitsOf = (row: Pick<Running, 'waits'>, proposals: readonly ProposalSummary[]): ProposalSummary[] => proposals.filter(p => row.waits.includes(p.id))

export function monitorAt<T extends Pick<Running, 'key' | 'waits'>>(rows: readonly T[], id: string | undefined): T | undefined {
  const asked = approvalOfKey(id)
  return rows.find(r => (asked === null ? r.key === id : r.waits.includes(asked)))
}

const rowsOf = (w: RunWork): Running[] => (w.family ? w.kids.flatMap(k => (k.row ? [k.row] : [])) : [w.row])

export function inOrder(works: readonly RunWork[], groups: readonly RunGroup[], proposals: readonly ProposalSummary[]): Waiting[] {
  return groups.flatMap(g => works.filter(w => w.group === g)).flatMap(rowsOf).flatMap(row => waitsOf(row, proposals).map(p => ({ row, p })))
}

export function nextAfter(list: readonly Waiting[], id: string, isFree?: (p: ProposalSummary) => boolean): string | undefined {
  const mine = list.find(x => x.p.id === id)
  if (!mine) return undefined
  const next = nextFree(list.map(x => x.p), id, isFree)
  return next ? approvalKey(next.id) : mine.row.key
}

export function rowText(p: Pick<ProposalSummary, 'headline' | 'about' | 'title' | 'status' | 'result' | 'isRunning' | 'preview' | 'kind'>): { top: string; sub: string; isFailed: boolean } {
  const isFailed = hasFailed(p)
  const preview = plainText(p.preview ?? '')
  const waits = isOffItsWork(p) ? [actionLine(p), preview].filter(Boolean).join(' · ') : preview || p.kind
  return { top: rowTop(p), sub: p.isRunning ? doingOf(p) : isFailed ? p.result?.message || 'failed' : waits, isFailed }
}
