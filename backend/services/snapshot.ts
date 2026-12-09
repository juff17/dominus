// The snapshot every client draws from: the agents, their counts, the
// proposals waiting and those handed back to their sessions, the notes left,
// and whether the agent watch is behind.
// dominusd builds it and sends it on /v1/events, which the desktop app
// follows.

import type { Agent } from '../agents/classify.ts'
import { type Lane, counts, laneOf, monitorsOf, watches, where } from '../agents/board.ts'
import { type Proposal, editable, runningNow, waitsOnYou } from '../agents/proposals.ts'
import type { AgentdState } from '../agents/tick.ts'
import { staleness } from './inbox/inbox.ts'
import { type Note, readNotes } from './inbox/items.ts'
import { sessionOf } from './inbox/approvals.ts'
import { agentOf } from './inbox/rows.ts'
import { canAlways } from './proposals.ts'

// `lane` is the board lane the agent shows in (agents/board.ts lanes()),
// null for a watcher that needs nothing: every client draws the same board
// from it rather than working it out again.
// `where` is where it runs, as its card says ("w2 · tab 3", "background").
export type ApiAgent = Agent & { isWatcher: boolean; isStopped: boolean; lane: Lane | null; where: string }

export type ProposalSummary = {
  id: string
  kind: string
  status: Proposal['status']
  at: number
  title: string
  // The title in parts, for a card that shows them on two lines; `ref` is
  // its PR's or MR's (#3, !128), '' for a Jira ticket. Null on a proposal
  // from before them.
  headline: { subject: string; action: string; detail: string; ref: string } | null
  agentId: string | null
  isRunning: boolean
  isEditable: boolean
  canAlways: boolean
  result: { isOk: boolean; message: string; at: number } | null
}

// A note an agent or a watcher left (services/notes.ts). `agentId` is the
// session it's from, as the tray finds it, null when that's gone.
export type ApiNote = Note & { agentId: string | null }

export type Snapshot = {
  at: number
  agents: ApiAgent[]
  counts: { needs: number; working: number; done: number; idle: number; watching: number; monitors: number; proposals: number; notes: number }
  proposals: ProposalSummary[]
  // Approved and handed back to their sessions, which do them now: shown as
  // waiting on the session, and not counted.
  handed: ProposalSummary[]
  // The tray lists these under Needs you, and Approvals beside the proposals.
  notes: ApiNote[]
  stale: string
  // A version of each resource a client fetches apart from the snapshot,
  // keyed by its path (a * is one path segment): when one changes, a client
  // holding that resource fetches it again. dominusd's routes name their
  // own (daemon/context.ts resource()).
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
    canAlways: canAlways(p),
    result: p.result ? { isOk: Boolean(p.result.ok), message: String(p.result.message ?? ''), at: Number(p.result.at ?? 0) } : null,
  }
}

export const apiAgent = (a: Agent): ApiAgent => ({ ...a, isWatcher: watches(a), isStopped: Boolean(a.stopped), lane: laneOf(a), where: where(a, 0) })

// `readProposals` gives every proposal on file, hand-backs included.
export function buildSnapshot(state: AgentdState | null, readProposals: () => Proposal[], steppedAt: number, revs: () => Record<string, string> = () => ({})): Snapshot {
  const list = state?.agents ?? []
  const all = readProposals()
    .map(p => summary(p, list))
    .sort((a, b) => b.at - a.at)
  const props = all.filter(waitsOnYou)
  const notes = readNotes().map(n => ({ ...n, agentId: agentOf(list, n.session, n.pane, n.tmux)?.id ?? null }))
  const c = counts(list)
  return {
    at: state?.at ?? 0,
    agents: list.map(apiAgent),
    counts: { ...c, monitors: monitorsOf(list).length, proposals: props.length, notes: notes.length },
    proposals: props,
    handed: all.filter(p => !waitsOnYou(p)),
    notes,
    stale: staleness(steppedAt),
    revs: revs(),
  }
}
