import type { Agent } from '../agents/classify.ts'
import { type Lane, counts, laneOf, monitorsOf, watches, where } from '../agents/board.ts'
import { type Proposal, waitsOnYou } from '../agents/proposals.ts'
import { type UntrustedRepo, heldStarts } from '../agents/holds.ts'
import type { AgentdState } from '../agents/tick.ts'
import { t } from '../core/text.ts'
import type { AgentPr, PrsOf } from '../clients/forge/agent-prs.ts'
import { agentOf } from '../agents/owner.ts'
import { type KeptMonitor, NO_LINKS, type SessionLinks, pastMonitors } from './agents/session-links.ts'
import { ownsNote } from '../server/caller.ts'
import { type Note, readNotes } from './workspace/public.ts'
import { type ProposalSummary, noPrs, summary } from './approvals/public.ts'
import { type FamilySources, type PrFamily, prFamilies } from './monitors/public.ts'

const BEHIND_MS = 10_000

export function staleness(steppedAt: number, now = Date.now()): string {
  const behind = now - steppedAt
  return behind > BEHIND_MS ? t('tray.stale.behind', { secs: Math.round(behind / 1000) }) : ''
}

export type ApiAgent = Agent & { isWatcher: boolean; isStopped: boolean; lane: Lane | null; where: string; prs: AgentPr[]; tickets: string[]; pastMonitors: KeptMonitor[]; closesWhenMerged: boolean | null }
type TicketsOf = () => Readonly<Record<string, readonly string[]>>

export type SnapshotLinks = Pick<FamilySources, 'openersOf' | 'prOf'> & {
  prsOf: PrsOf
  listedPrsOf: PrsOf
  ticketsOf: TicketsOf
  linksOf: (id: string) => SessionLinks
  closesOf: (a: Agent) => boolean | null
}
type Seen = { state: AgentdState | null; proposals: readonly Proposal[]; steppedAt: number; revs: () => Record<string, string> }

type ApiNote = Note & { agentId: string | null }

export type Snapshot = {
  at: number
  agents: ApiAgent[]
  families: PrFamily[]
  counts: { needs: number; working: number; done: number; idle: number; watching: number; monitors: number; proposals: number; notes: number }
  proposals: ProposalSummary[]
  handed: ProposalSummary[]
  scheduled: ProposalSummary[]
  notes: ApiNote[]
  untrusted: UntrustedRepo[]
  stale: string
  revs: Record<string, string>
}

export const apiAgent = (a: Agent, prsOf: PrsOf = noPrs, tickets: readonly string[] = [], kept: SessionLinks = NO_LINKS, closesWhenMerged: boolean | null = null): ApiAgent => ({ ...a, isWatcher: watches(a), isStopped: Boolean(a.stopped), lane: laneOf(a), where: where(a, 0), prs: prsOf(a), tickets: [...tickets], pastMonitors: pastMonitors(kept, a), closesWhenMerged })

type ProposalLists = Pick<Snapshot, 'proposals' | 'handed' | 'scheduled'>

export function proposalLists(proposals: readonly Proposal[], agents: readonly Agent[], prsOf: PrsOf): ProposalLists {
  const all = proposals.map(p => summary(p, agents, prsOf)).sort((a, b) => b.at - a.at)
  return { proposals: all.filter(waitsOnYou), handed: all.filter(p => p.status === 'handed'), scheduled: all.filter(p => p.status === 'scheduled') }
}

export function buildSnapshot({ state, proposals, steppedAt, revs }: Seen, w: SnapshotLinks): Snapshot {
  const list = state?.agents ?? []
  const kept = new Map(list.map(a => [a.id, w.linksOf(a.id)]))
  const linked = w.ticketsOf()
  const tickets = new Map(list.map(a => [a.id, [...new Set([...(linked[a.id] ?? []), ...(kept.get(a.id)?.tickets ?? [])])]]))
  const prs = new Map(list.map(a => [a.id, w.listedPrsOf(a)]))
  const listedPrs = (a: Pick<Agent, 'id'>): AgentPr[] => prs.get(a.id) ?? []
  const listed = proposalLists(proposals, list, w.prsOf)
  const notes = readNotes().map(n => ({ ...n, agentId: agentOf(list, n.session, n.pane, n.tmux)?.id ?? null }))
  const c = counts(list)
  return {
    at: state?.at ?? 0,
    agents: list.map(a => apiAgent(a, listedPrs, tickets.get(a.id), kept.get(a.id), w.closesOf(a))),
    families: prFamilies(list, { openersOf: w.openersOf, prOf: w.prOf, prsOf: listedPrs, ticketsOf: id => tickets.get(id) ?? [], keptOf: id => kept.get(id)?.prs ?? [] }),
    counts: { ...c, monitors: monitorsOf(list).length, proposals: listed.proposals.filter(p => p.isOnApprovals).length, notes: notes.length },
    ...listed,
    notes,
    untrusted: heldStarts.list(),
    stale: staleness(steppedAt),
    revs: revs(),
  }
}

export function callerSnapshot(s: Snapshot, caller: Pick<Agent, 'id'>, agents: readonly Agent[]): Snapshot {
  return {
    ...s,
    proposals: s.proposals.filter(p => p.agentId === caller.id),
    handed: s.handed.filter(p => p.agentId === caller.id),
    notes: s.notes.filter(n => ownsNote(caller, n, agents)),
    untrusted: [],
  }
}
