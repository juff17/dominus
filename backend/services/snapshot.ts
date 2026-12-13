import type { Agent } from '../agents/classify.ts'
import { type Lane, counts, laneOf, monitorsOf, watches, where } from '../agents/board.ts'
import { type Proposal, editable, onApprovals, runningNow, waitsOnYou } from '../agents/proposals.ts'
import type { AgentdState } from '../agents/tick.ts'
import { t } from '../core/text.ts'
import type { AgentPr } from './monitors/agent-prs.ts'
import { type Note, readNotes } from './notes.ts'
import { agentOf, sessionOf } from './owner.ts'
import { canAlways } from './proposals.ts'

const BEHIND_MS = 10_000

export function staleness(steppedAt: number, now = Date.now()): string {
  const behind = now - steppedAt
  return behind > BEHIND_MS ? t('tray.stale.behind', { secs: Math.round(behind / 1000) }) : ''
}

export type ApiAgent = Agent & { isWatcher: boolean; isStopped: boolean; lane: Lane | null; where: string; prs: AgentPr[] }

export type PrsOf = (a: Agent) => AgentPr[]
const noPrs: PrsOf = () => []

export type ProposalSummary = {
  id: string
  kind: string
  status: Proposal['status']
  at: number
  title: string
  headline: { subject: string; action: string; detail: string; ref: string } | null
  agentId: string | null
  isRunning: boolean
  isEditable: boolean
  isOnApprovals: boolean
  canAlways: boolean
  result: { isOk: boolean; message: string; at: number } | null
}

export type ApiNote = Note & { agentId: string | null }

export type Snapshot = {
  at: number
  agents: ApiAgent[]
  counts: { needs: number; working: number; done: number; idle: number; watching: number; monitors: number; proposals: number; notes: number }
  proposals: ProposalSummary[]
  handed: ProposalSummary[]
  notes: ApiNote[]
  stale: string
  revs: Record<string, string>
}

export function summary(p: Proposal & { running?: unknown; result?: { ok?: boolean; message?: string; at?: number } }, agents: readonly Agent[]): ProposalSummary {
  return {
    id: p.id,
    kind: p.kind,
    status: p.status,
    at: p.at ?? 0,
    title: p.title ?? p.kind,
    headline: p.subject && p.action ? { subject: p.subject, action: p.action, detail: p.detail ?? '', ref: p.pr?.ref ?? '' } : null,
    agentId: sessionOf(p, agents)?.id ?? null,
    isRunning: runningNow(p.running),
    isEditable: editable(p) && waitsOnYou(p),
    isOnApprovals: onApprovals(p),
    canAlways: canAlways(p),
    result: p.result ? { isOk: Boolean(p.result.ok), message: String(p.result.message ?? ''), at: Number(p.result.at ?? 0) } : null,
  }
}

export const apiAgent = (a: Agent, prsOf: PrsOf = noPrs): ApiAgent => ({ ...a, isWatcher: watches(a), isStopped: Boolean(a.stopped), lane: laneOf(a), where: where(a, 0), prs: prsOf(a) })

export function buildSnapshot(
  state: AgentdState | null,
  readProposals: () => Proposal[],
  steppedAt: number,
  revs: () => Record<string, string> = () => ({}),
  prsOf: PrsOf = noPrs,
): Snapshot {
  const list = state?.agents ?? []
  const all = readProposals()
    .map(p => summary(p, list))
    .sort((a, b) => b.at - a.at)
  const props = all.filter(waitsOnYou)
  const notes = readNotes().map(n => ({ ...n, agentId: agentOf(list, n.session, n.pane, n.tmux)?.id ?? null }))
  const c = counts(list)
  return {
    at: state?.at ?? 0,
    agents: list.map(a => apiAgent(a, prsOf)),
    counts: { ...c, monitors: monitorsOf(list).length, proposals: props.filter(p => p.isOnApprovals).length, notes: notes.length },
    proposals: props,
    handed: all.filter(p => !waitsOnYou(p)),
    notes,
    stale: staleness(steppedAt),
    revs: revs(),
  }
}
