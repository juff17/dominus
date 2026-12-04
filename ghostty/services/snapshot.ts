// The snapshot every client draws from: the agents, their counts, the
// proposals waiting, the notes left, and whether the agent watch is behind.
// dominusd builds it and sends it on /v1/events; the hub, the rail and the
// popups follow it (feed.ts), as the desktop app does.

import type { Agent } from '../agents/classify.ts'
import { counts, monitorsOf, watches } from '../agents/board.ts'
import { type Proposal, editable } from '../agents/proposals.ts'
import type { AgentdState } from '../agents/tick.ts'
import { staleness } from './inbox/inbox.ts'
import { type Note, readNotes } from './inbox/items.ts'
import { sessionOf } from './inbox/approvals.ts'
import { canAlways } from './proposals.ts'

export type ApiAgent = Agent & { isWatcher: boolean; isStopped: boolean }

export type ProposalSummary = {
  id: string
  kind: string
  status: Proposal['status']
  at: number
  title: string
  agentId: string | null
  isRunning: boolean
  isEditable: boolean
  canAlways: boolean
  result: { isOk: boolean; message: string; at: number } | null
}

export type Snapshot = {
  at: number
  agents: ApiAgent[]
  counts: { needs: number; working: number; done: number; idle: number; watching: number; monitors: number; proposals: number; notes: number }
  proposals: ProposalSummary[]
  notes: Note[]
  stale: string
}

export function summary(p: Proposal & { running?: unknown; result?: { ok?: boolean; message?: string; at?: number } }, agents: readonly Agent[]): ProposalSummary {
  return {
    id: p.id,
    kind: p.kind,
    status: p.status,
    at: p.at ?? 0,
    title: p.title ?? p.kind,
    agentId: sessionOf(p, agents)?.id ?? null,
    isRunning: Boolean(p.running),
    isEditable: editable(p),
    canAlways: canAlways(p),
    result: p.result ? { isOk: Boolean(p.result.ok), message: String(p.result.message ?? ''), at: Number(p.result.at ?? 0) } : null,
  }
}

export const apiAgent = (a: Agent): ApiAgent => ({ ...a, isWatcher: watches(a), isStopped: Boolean(a.stopped) })

export function buildSnapshot(state: AgentdState | null, readProposals: () => Proposal[], steppedAt: number): Snapshot {
  const list = state?.agents ?? []
  const props = readProposals()
    .map(p => summary(p, list))
    .sort((a, b) => b.at - a.at)
  const notes = readNotes()
  const c = counts(list)
  return {
    at: state?.at ?? 0,
    agents: list.map(apiAgent),
    counts: { ...c, monitors: monitorsOf(list).length, proposals: props.length, notes: notes.length },
    proposals: props,
    notes,
    stale: staleness(steppedAt),
  }
}
