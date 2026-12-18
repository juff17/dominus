import type { Agent } from '../agents/classify.ts'
import { type Lane, counts, laneOf, monitorsOf, watches, where } from '../agents/board.ts'
import { type Proposal, editable, onApprovals, runningNow, waitsOnYou } from '../agents/proposals.ts'
import { type UntrustedRepo, heldStarts } from '../agents/holds.ts'
import type { AgentdState } from '../agents/tick.ts'
import { t } from '../core/text.ts'
import type { AgentPr } from './monitors/agent-prs.ts'
import { type Author, type Watcher, openedByOf, watchersOf } from './monitors/links.ts'
import { type Note, readNotes } from './notes.ts'
import { agentOf, sessionOf } from './owner.ts'
import { canAlways } from './proposals.ts'
import { ticketIn } from './proposals/headline.ts'

const BEHIND_MS = 10_000

export function staleness(steppedAt: number, now = Date.now()): string {
  const behind = now - steppedAt
  return behind > BEHIND_MS ? t('tray.stale.behind', { secs: Math.round(behind / 1000) }) : ''
}

export type ApiAgent = Agent & { isWatcher: boolean; isStopped: boolean; lane: Lane | null; where: string; prs: AgentPr[]; tickets: string[]; watchers?: Watcher[]; openedBy?: Author }
export type TicketsOf = () => Readonly<Record<string, readonly string[]>>

export type PrsOf = (a: Pick<Agent, 'id' | 'cwd' | 'branch'>) => AgentPr[]
const noPrs: PrsOf = () => []
const noTickets: TicketsOf = () => ({})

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
  work: Work
}

type WorkMr = { ref: string; title: string; url: string }
export type Work = { repo: string; forge: string; mr: WorkMr | null; ticket: string; branch: string; base: string; worktree: string; agent: string }

const lastPart = (path: string): string => path.replace(/\/+$/, '').split('/').at(-1) ?? ''

function workOf(p: Proposal, agent: Agent | undefined, prs: readonly AgentPr[]): Work {
  const pr = p.pr ?? {}
  const isJira = pr.forge === 'jira'
  const isMr = !isJira && !pr.isPipeline && pr.number !== undefined && pr.number !== ''
  const branch = p.branch || (!isJira && !isMr && !pr.isPipeline ? (pr.ref ?? '') : '') || agent?.branch || ''
  const listed = isMr ? prs.find(x => String(x.number) === String(pr.number)) : prs[0]
  const mr = isMr ? { ref: pr.ref ?? `#${pr.number}`, title: listed?.title ?? '', url: pr.url ?? listed?.url ?? '' } : listed ? { ref: listed.ref, title: listed.title, url: listed.url } : null
  return {
    repo: (!isJira && pr.repo) || lastPart(agent?.repo ?? ''),
    forge: isJira ? '' : (pr.forge ?? listed?.forge ?? ''),
    mr,
    ticket: ticketIn(branch) || (isJira ? String(pr.number ?? '') : ''),
    branch,
    base: p.base ?? '',
    worktree: p.worktree || agent?.worktree || '',
    agent: agent?.title ?? '',
  }
}

export type ApiNote = Note & { agentId: string | null }

export type Snapshot = {
  at: number
  agents: ApiAgent[]
  counts: { needs: number; working: number; done: number; idle: number; watching: number; monitors: number; proposals: number; notes: number }
  proposals: ProposalSummary[]
  handed: ProposalSummary[]
  scheduled: ProposalSummary[]
  notes: ApiNote[]
  untrusted: UntrustedRepo[]
  stale: string
  revs: Record<string, string>
}

export function summary(p: Proposal & { running?: unknown; result?: { ok?: boolean; message?: string; at?: number } }, agents: readonly Agent[], prsOf: PrsOf = noPrs): ProposalSummary {
  const agent = sessionOf(p, agents)
  return {
    id: p.id,
    kind: p.kind,
    status: p.status,
    at: p.at ?? 0,
    title: p.title ?? p.kind,
    headline: p.subject && p.action ? { subject: p.subject, action: p.action, detail: p.detail ?? '', ref: p.pr?.ref ?? '' } : null,
    agentId: agent?.id ?? null,
    isRunning: runningNow(p.running),
    isEditable: editable(p) && waitsOnYou(p),
    isOnApprovals: onApprovals(p),
    canAlways: canAlways(p),
    result: p.result ? { isOk: Boolean(p.result.ok), message: String(p.result.message ?? ''), at: Number(p.result.at ?? 0) } : null,
    work: workOf(p, agent, agent ? prsOf(agent) : []),
  }
}

export const apiAgent = (a: Agent, prsOf: PrsOf = noPrs, tickets: readonly string[] = []): ApiAgent => ({ ...a, isWatcher: watches(a), isStopped: Boolean(a.stopped), lane: laneOf(a), where: where(a, 0), prs: prsOf(a), tickets: [...tickets] })

function linkedAgents(list: readonly Agent[], prsOf: PrsOf, tickets: Readonly<Record<string, readonly string[]>> = {}): ApiAgent[] {
  const prs = new Map(list.map(a => [a.id, prsOf(a)]))
  const urlsOf = (a: Pick<Agent, 'id'>): AgentPr[] => prs.get(a.id) ?? []
  return list.map(a => {
    const watchers = watchersOf(a, list, urlsOf)
    const openedBy = openedByOf(a, list, urlsOf)
    return { ...apiAgent(a, urlsOf, tickets[a.id]), ...(watchers.length ? { watchers } : {}), ...(openedBy ? { openedBy } : {}) }
  })
}

export function buildSnapshot(
  state: AgentdState | null,
  readProposals: () => Proposal[],
  steppedAt: number,
  revs: () => Record<string, string> = () => ({}),
  prsOf: PrsOf = noPrs,
  listedPrsOf: PrsOf = prsOf,
  ticketsOf: TicketsOf = noTickets,
): Snapshot {
  const list = state?.agents ?? []
  const tickets = ticketsOf()
  const all = readProposals()
    .map(p => summary(p, list, prsOf))
    .sort((a, b) => b.at - a.at)
  const props = all.filter(waitsOnYou)
  const notes = readNotes().map(n => ({ ...n, agentId: agentOf(list, n.session, n.pane, n.tmux)?.id ?? null }))
  const c = counts(list)
  return {
    at: state?.at ?? 0,
    agents: linkedAgents(list, listedPrsOf, tickets),
    counts: { ...c, monitors: monitorsOf(list).length, proposals: props.filter(p => p.isOnApprovals).length, notes: notes.length },
    proposals: props,
    handed: all.filter(p => p.status === 'handed'),
    scheduled: all.filter(p => p.status === 'scheduled'),
    notes,
    untrusted: heldStarts.list(),
    stale: staleness(steppedAt),
    revs: revs(),
  }
}
