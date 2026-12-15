import { existsSync } from 'node:fs'
import { type Proposal, cleanProposal } from '../agents/proposals.ts'
import { forHost, parsePrUrl } from '../core/forge.ts'
import { isRecord, num, rec, records, str } from '../core/json.ts'
import type { Logger } from '../core/log.ts'
import { readStateFile, withFileLock, writeStateFile } from '../core/state-file.ts'
import { fileVersion } from '../core/versions.ts'
import type { By } from './proposals/engine.ts'
import { sameUrl } from './monitors/rows.ts'
import { ticketIn } from './proposals/headline.ts'
import type { HistoryEntry, Stored } from './proposals/types.ts'
import type { ProposalSummary, Work } from './snapshot.ts'
import type { Links } from './tickets/board.ts'

export const KEEP_MS = 90 * 24 * 3600_000
const MAX_KEPT = 5000
const MAX_TEXT = 20_000

const OUTCOMES = ['done', 'rejected', 'failed', 'handed'] as const
type Outcome = (typeof OUTCOMES)[number]
const APPROVERS = ['user', 'auto', 'agent'] as const satisfies readonly By[]

type SettledCommit = { sha: string; subject: string; added: number; removed: number; isDropped: boolean }
export type SettledApproval = {
  id: string
  kind: string
  outcome: Outcome
  by: By
  proposedAt: number
  settledAt: number
  title: string
  message: string
  url: string
  body: string
  isEdited: boolean
  thread: { author: string; where: string; body: string } | null
  commits: SettledCommit[]
  agentId: string | null
  work: Work
}

const outcomeOf = (v: unknown): Outcome | undefined => OUTCOMES.find(o => o === v)
const text = (v: unknown): string => str(v).slice(0, MAX_TEXT)

function openedMr(p: Proposal, url: string): Work['mr'] {
  const opened = parsePrUrl(url)
  return opened ? { ref: `${opened.repo.kind === 'github' ? '#' : '!'}${opened.number}`, title: str(p.pr_title), url } : null
}

export function settledOf(stored: Stored, by: By, summaryOf: (p: Proposal) => ProposalSummary): SettledApproval | null {
  const outcome = outcomeOf(stored.status)
  if (!outcome) return null
  const p = cleanProposal(stored as unknown as Proposal)
  const s = summaryOf(p)
  const result = rec(stored.result)
  const url = str(result.url)
  const dropped = new Set(Array.isArray(result.drop) ? result.drop : [])
  const mr = p.kind === 'open' && outcome === 'done' ? openedMr(p, url) : null
  return {
    id: p.id,
    kind: p.kind,
    outcome,
    by,
    proposedAt: p.at ?? 0,
    settledAt: num(result.at) || (p.at ?? 0),
    title: s.headline ? [s.headline.action, s.headline.detail].filter(Boolean).join(' · ') : s.title,
    message: text(result.message),
    url: url || (p.thread?.url ?? p.pr?.url ?? ''),
    body: text(p.body),
    isEdited: stored.edited === true,
    thread: p.thread?.body ? { author: p.thread.author ?? '', where: p.thread.where ?? '', body: text(p.thread.body) } : null,
    commits: (p.commits ?? []).map(c => ({ sha: str(c.sha), subject: str(c.subject), added: num(c.added), removed: num(c.removed), isDropped: dropped.has(c.sha) })),
    agentId: p.claude_session || null,
    work: workFrom(mr ? { ...s.work, mr } : s.work),
  }
}

const SAME_SETTLE_MS = 1000
const NOT_KEPT = "From the hub's log, which keeps no text or commits"
const LOGGED: Record<string, string> = { push: 'Push or rebase', open: 'Open PR', retry: 'Retry job', manual: 'Run job', deploy: 'Deploy', move: 'Move commits', reply: 'Reply', comment: 'Comment', general: 'Comment', jira: 'Jira comment', worktree: 'Remove worktree' }

function loggedWork(key: string, known: readonly SettledApproval[]): Work {
  const bare = workFrom({})
  const jira = /^jira:([A-Z][A-Z0-9_]*-\d+)$/.exec(key)
  if (jira) return { ...bare, ticket: jira[1] }
  const at = /^([^/]+)\/(.+?)(?:#(\d+)|@(.+)|\/pipelines\/\d+)$/.exec(key)
  if (!at || key.startsWith('worktree:')) return bare
  const [, host, project, number, branch = ''] = at
  const forge = forHost(host)
  const repo = project.split('/').at(-1) ?? project
  const url = !number || !forge ? '' : `https://${host}/${project}/${forge === 'github' ? 'pull' : '-/merge_requests'}/${number}`
  const same = known.find(e => (url ? sameUrl(e.work.mr?.url ?? '') === sameUrl(url) : branch && e.work.mr && e.work.repo === repo && e.work.branch === branch))
  if (same) return { ...same.work, agent: '' }
  return { ...bare, repo, forge: forge ?? '', mr: number ? { ref: `${forge === 'gitlab' ? '!' : '#'}${number}`, title: '', url } : null, ticket: ticketIn(branch), branch }
}

export function missedOf(logged: readonly HistoryEntry[], known: readonly SettledApproval[]): SettledApproval[] {
  return logged.flatMap(l => {
    const at = num(l.at)
    const kind = str(l.kind)
    const agentId = str(l.claude_session) || null
    if (!at || !kind || known.some(e => e.kind === kind && e.agentId === agentId && Math.abs(e.settledAt - at) < SAME_SETTLE_MS)) return []
    const work = loggedWork(str(l.pr), known)
    return [
      {
        id: `log-${at}-${kind}`,
        kind,
        outcome: l.ok === true ? 'done' : 'failed',
        by: l.auto === true ? 'auto' : 'user',
        proposedAt: at,
        settledAt: at,
        title: [LOGGED[kind] ?? kind, str(l.name)].filter(Boolean).join(' · '),
        message: NOT_KEPT,
        url: work.mr?.url ?? '',
        body: '',
        isEdited: false,
        thread: null,
        commits: [],
        agentId,
        work,
      },
    ]
  })
}

function ticketsByPr(links: Record<string, Links>): Map<string, string> {
  return new Map(Object.entries(links).flatMap(([key, roles]) => Object.values(roles).flatMap(link => (link?.prs ?? []).map(p => [sameUrl(p.url), key] as const))))
}

function workFrom(v: unknown): Work {
  const w = rec(v)
  const mr = isRecord(w.mr) ? { ref: str(w.mr.ref), title: str(w.mr.title), url: str(w.mr.url) } : null
  return { repo: str(w.repo), forge: str(w.forge), mr, ticket: str(w.ticket), branch: str(w.branch), base: str(w.base), worktree: str(w.worktree), agent: str(w.agent) }
}

function entryFrom(e: Record<string, unknown>): SettledApproval[] {
  const outcome = outcomeOf(e.outcome)
  if (!outcome || !str(e.id)) return []
  return [
    {
      id: str(e.id),
      kind: str(e.kind),
      outcome,
      by: APPROVERS.find(b => b === e.by) ?? 'user',
      proposedAt: num(e.proposedAt),
      settledAt: num(e.settledAt),
      title: str(e.title),
      message: str(e.message),
      url: str(e.url),
      body: str(e.body),
      isEdited: e.isEdited === true,
      thread: isRecord(e.thread) ? { author: str(e.thread.author), where: str(e.thread.where), body: str(e.thread.body) } : null,
      commits: records(e.commits).map(c => ({ sha: str(c.sha), subject: str(c.subject), added: num(c.added), removed: num(c.removed), isDropped: c.isDropped === true })),
      agentId: str(e.agentId) || null,
      work: workFrom(e.work),
    },
  ]
}

const parse = (v: unknown): SettledApproval[] => records(rec(v).approvals).flatMap(entryFrom)

const matches = (e: SettledApproval, q: string): boolean => {
  const { work: w } = e
  return [e.title, e.message, e.body, e.outcome, w.repo, w.mr?.ref, w.mr?.title, w.ticket, w.branch, w.agent, ...e.commits.map(c => c.subject)].some(s => s?.toLowerCase().includes(q))
}

type ApprovalHistoryWorld = { file: string; log: Pick<Logger, 'warn' | 'info'>; now?: () => number; links?: () => Record<string, Links> }

export type ApprovalHistory = {
  isNew: () => boolean
  add: (entries: readonly SettledApproval[]) => void
  list: (q?: string, limit?: number) => { approvals: SettledApproval[]; total: number }
  version: () => string
}

export function approvalHistory(w: ApprovalHistoryWorld): ApprovalHistory {
  const now = w.now ?? Date.now
  let cached: { version: string; all: SettledApproval[] } | null = null

  const kept = (all: readonly SettledApproval[]): SettledApproval[] => {
    const since = now() - KEEP_MS
    return all.filter(e => e.settledAt >= since)
  }

  function read(): SettledApproval[] {
    const version = fileVersion(w.file)
    if (cached?.version !== version) cached = { version, all: readStateFile({ file: w.file, parse, log: w.log, unreadable: 'approval history unreadable' }) }
    return cached.all
  }

  function withTickets(all: readonly SettledApproval[]): SettledApproval[] {
    const tickets = ticketsByPr(w.links?.() ?? {})
    return all.map(e => {
      const ticket = e.work.ticket || !e.work.mr ? '' : tickets.get(sameUrl(e.work.mr.url))
      return ticket ? { ...e, work: { ...e.work, ticket } } : e
    })
  }

  return {
    isNew: () => !existsSync(w.file),
    add: entries =>
      withFileLock(w.file, () => {
        const approvals = kept([...entries, ...read()])
          .sort((a, b) => b.settledAt - a.settledAt)
          .slice(0, MAX_KEPT)
        writeStateFile(w.file, { v: 1, approvals })
      }),
    list: (q = '', limit = MAX_KEPT) => {
      const needle = q.trim().toLowerCase()
      const found = withTickets(kept(read())).filter(e => !needle || matches(e, needle))
      return { approvals: found.slice(0, limit), total: found.length }
    },
    version: () => fileVersion(w.file),
  }
}
