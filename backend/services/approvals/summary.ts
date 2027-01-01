import type { Agent } from '../../agents/classify.ts'
import { type Proposal, type ProposalPr, ProposalStatus, Telling, editable, onApprovals, runningNow, waitsOnYou } from '../../agents/proposals.ts'
import { text } from '../../core/coerce.ts'
import { num, str } from '../../core/json.ts'
import type { AgentPr, PrsOf } from '../../clients/forge/agent-prs.ts'
import { byId, sessionOf } from '../../agents/owner.ts'
import { canAlways } from './decisions.ts'
import { ticketIn } from './headline.ts'

export const noPrs: PrsOf = () => []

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
  isUntold?: true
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

function isUntold(p: Proposal, agents: readonly Agent[]): boolean {
  if (p.status !== ProposalStatus.Handed || p.reported) return false
  const a = byId(agents, p.claude_session)
  return !a || a.stopped === true || p.telling === Telling.Failed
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
    ...(isUntold(p, agents) ? { isUntold: true as const } : {}),
    work,
  }
}

export type ProposalLists = { proposals: ProposalSummary[]; handed: ProposalSummary[]; scheduled: ProposalSummary[] }

export function proposalLists(proposals: readonly Proposal[], agents: readonly Agent[], prsOf: PrsOf): ProposalLists {
  const all = proposals.map(p => summary(p, agents, prsOf)).sort((a, b) => b.at - a.at)
  return { proposals: all.filter(waitsOnYou), handed: all.filter(p => p.status === 'handed'), scheduled: all.filter(p => p.status === 'scheduled') }
}
