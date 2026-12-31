import type { Agent } from '../agents/classify.ts'
import { type Lane, counts, laneOf, monitorsOf, watches, where } from '../agents/board.ts'
import { type Proposal, type ProposalPr, editable, onApprovals, runningNow, waitsOnYou } from '../agents/proposals.ts'
import { type UntrustedRepo, heldStarts } from '../agents/holds.ts'
import type { AgentdState } from '../agents/tick.ts'
import { text } from '../core/coerce.ts'
import { num, str } from '../core/json.ts'
import { t } from '../core/text.ts'
import type { AgentPr, PrsOf } from '../clients/forge/agent-prs.ts'
import { type FamilySources, type PrFamily, prFamilies } from './monitors/families.ts'
import { agentOf, sessionOf } from '../agents/owner.ts'
import { type KeptMonitor, NO_LINKS, type SessionLinks, pastMonitors } from './session-links.ts'
import { canAlways } from './approvals/decisions.ts'
import { ticketIn } from './approvals/headline.ts'
import { ownsNote } from '../server/caller.ts'
import { type Note, readNotes } from './workspace/public.ts'

const BEHIND_MS = 10_000

export function staleness(steppedAt: number, now = Date.now()): string {
  const behind = now - steppedAt
  return behind > BEHIND_MS ? t('tray.stale.behind', { secs: Math.round(behind / 1000) }) : ''
}

export type ApiAgent = Agent & { isWatcher: boolean; isStopped: boolean; lane: Lane | null; where: string; prs: AgentPr[]; tickets: string[]; pastMonitors: KeptMonitor[]; closesWhenMerged: boolean | null }
type TicketsOf = () => Readonly<Record<string, readonly string[]>>

const noPrs: PrsOf = () => []

export type ProposalSummary = {
  id: string
  kind: string
  status: Proposal['status']
  at: number
  title: string
  headline: { subject: string; action: string; detail: string; ref: string } | null
  about: { ref: string; title: string }
  preview: string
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

const same = (a: string | undefined, b: string): boolean => !a || a.toLowerCase() === b.toLowerCase()
const prIn = (prs: readonly AgentPr[], pr: ProposalPr, n: string | number | undefined): AgentPr | undefined => prs.find(x => String(x.number) === String(n) && same(pr.host, x.host) && same(pr.project, x.repo))

function workOf(p: Proposal, agent: Agent | undefined, prs: readonly AgentPr[]): Work {
  const pr = p.pr ?? {}
  const isJira = pr.forge === 'jira'
  const isMr = !isJira && !pr.isPipeline && pr.number !== undefined && pr.number !== ''
  const branch = p.branch || (!isJira && !isMr && !pr.isPipeline ? (pr.ref ?? '') : '') || agent?.branch || ''
  const listed = isMr ? prIn(prs, pr, pr.number) : prs[0]
  const mr = isMr ? { ref: pr.ref ?? `#${pr.number}`, title: listed?.title || pr.title || '', url: pr.url ?? listed?.url ?? '' } : listed ? { ref: listed.ref, title: listed.title, url: listed.url } : null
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

function aboutOf(p: Proposal, work: Work, prs: readonly AgentPr[]): ProposalSummary['about'] {
  const pr = p.pr ?? {}
  if (pr.forge === 'jira') return { ref: String(pr.number ?? ''), title: pr.title ?? '' }
  if (p.kind === 'open') return { ref: '', title: str(p.pr_title) || work.branch }
  if (pr.isPipeline) {
    const from = prIn(prs, pr, p.job?.pr_number)
    return from ? { ref: from.ref, title: from.title } : { ref: '', title: `${pr.repo ?? ''} ${pr.ref ?? ''}`.trim() }
  }
  if (p.kind !== 'worktree' && work.mr) return { ref: work.mr.ref, title: work.mr.title || p.branch || '' }
  return { ref: '', title: p.subject || work.branch || work.agent }
}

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

const PREVIEW_CHARS = 200
const previewOf = (p: Proposal): string => [p.body, p.briefing, p.context, p.job?.reason].find(x => typeof x === 'string' && x.trim())?.replace(/\s+/g, ' ').trim().slice(0, PREVIEW_CHARS) ?? ''

export function summary(p: Proposal & { running?: unknown; result?: { ok?: boolean; message?: string; at?: number } }, agents: readonly Agent[], prsOf: PrsOf = noPrs): ProposalSummary {
  const agent = sessionOf(p, agents)
  const prs = agent ? prsOf(agent) : []
  const work = workOf(p, agent, prs)
  return {
    id: p.id,
    kind: p.kind,
    status: p.status,
    at: p.at ?? 0,
    title: p.title ?? p.kind,
    headline: p.subject && p.action ? { subject: p.subject, action: p.action, detail: p.detail ?? '', ref: p.pr?.ref ?? '' } : null,
    about: aboutOf(p, work, prs),
    preview: previewOf(p),
    agentId: agent?.id ?? null,
    isRunning: runningNow(p.running),
    isEditable: editable(p) && waitsOnYou(p),
    isOnApprovals: onApprovals(p),
    canAlways: canAlways(p),
    result: p.result ? { isOk: Boolean(p.result.ok), message: text(p.result.message), at: num(p.result.at) } : null,
    work,
  }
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
