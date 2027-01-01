import { type Proposal, ProposalStatus, cleanProposal, isFinal, withTries } from '../../agents/proposals.ts'
import { type JsonRecord, isRecord, num, rec, records, str } from '../../core/json.ts'
import { parsePrUrl } from '../../core/forge.ts'
import { named, prRef } from '../../core/pr-label.ts'
import type { ProposalSummary, Work } from './summary.ts'
import { By, type Stored } from './types.ts'

const MAX_TEXT = 20_000

export const Outcome = { Done: 'done', Rejected: 'rejected', Failed: 'failed', Handed: 'handed' } as const
export type Outcome = (typeof Outcome)[keyof typeof Outcome]
const OUTCOMES: readonly Outcome[] = Object.values(Outcome)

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
  postedBody?: string
  isEdited: boolean
  thread: { author: string; where: string; body: string } | null
  commits: SettledCommit[]
  agentId: string | null
  work: Work
}
export type Tried = { entry: SettledApproval; tie: number }

const outcomeOf = (v: unknown): Outcome | undefined => OUTCOMES.find(o => o === v)
const text = (v: unknown): string => str(v).slice(0, MAX_TEXT)

function openedMr(p: Proposal, url: string): Work['mr'] {
  const opened = parsePrUrl(url)
  return opened ? { ref: prRef(opened.repo.kind, opened.number), title: str(p.pr_title), url } : null
}

type FromRecord = Pick<SettledApproval, 'id' | 'kind' | 'proposedAt' | 'agentId' | 'body' | 'thread' | 'commits'>

function fromRecord(stored: Stored, p = cleanProposal(stored)): FromRecord {
  const { drop } = rec(stored.result)
  const dropped = new Set(Array.isArray(drop) ? drop : [])
  return {
    id: p.id,
    kind: p.kind,
    proposedAt: p.at ?? 0,
    agentId: p.claude_session || null,
    body: text(p.body),
    thread: p.thread?.body ? { author: p.thread.author ?? '', where: p.thread.where ?? '', body: text(p.thread.body) } : null,
    commits: (p.commits ?? []).map(c => ({ sha: str(c.sha), subject: str(c.subject), added: num(c.added), removed: num(c.removed), isDropped: dropped.has(c.sha) })),
  }
}

export function settledOf(stored: Stored, by: By, summaryOf: (p: Proposal) => ProposalSummary): SettledApproval | null {
  const outcome = outcomeOf(stored.status)
  if (!outcome) return null
  const p = cleanProposal(stored)
  const s = summaryOf(p)
  const result = rec(stored.result)
  const url = str(result.url)
  const mr = p.kind === 'open' && outcome === Outcome.Done ? openedMr(p, url) : null
  return {
    ...fromRecord(stored, p),
    outcome,
    by,
    settledAt: num(result.at) || (p.at ?? 0),
    title: s.headline ? [s.headline.action, p.kind === 'jira' ? named(s.about.ref, s.about.title) : '', s.headline.detail].filter(Boolean).join(' · ') : s.title,
    message: text(result.message),
    url: url || (p.thread?.url ?? p.pr?.url ?? ''),
    ...(typeof stored.posted_body === 'string' ? { postedBody: text(stored.posted_body) } : {}),
    isEdited: stored.edited === true,
    work: workFrom(mr ? { ...s.work, mr } : s.work),
  }
}

function workFrom(v: unknown): Work {
  const w = rec(v)
  const mr = isRecord(w.mr) ? { ref: str(w.mr.ref), title: str(w.mr.title), url: str(w.mr.url) } : null
  return { repo: str(w.repo), forge: str(w.forge), mr, ticket: str(w.ticket), branch: str(w.branch), base: str(w.base), worktree: str(w.worktree), agent: str(w.agent) }
}

export function entryFrom(e: JsonRecord): SettledApproval[] {
  const outcome = outcomeOf(e.outcome)
  if (!outcome || !str(e.id)) return []
  return [
    {
      id: str(e.id),
      kind: str(e.kind),
      outcome,
      by: Object.values(By).find(b => b === e.by) ?? By.User,
      proposedAt: num(e.proposedAt),
      settledAt: num(e.settledAt),
      title: str(e.title),
      message: str(e.message),
      url: str(e.url),
      body: str(e.body),
      ...(typeof e.postedBody === 'string' ? { postedBody: e.postedBody } : {}),
      isEdited: e.isEdited === true,
      thread: isRecord(e.thread) ? { author: str(e.thread.author), where: str(e.thread.where), body: str(e.thread.body) } : null,
      commits: records(e.commits).map(c => ({ sha: str(c.sha), subject: str(c.subject), added: num(c.added), removed: num(c.removed), isDropped: c.isDropped === true })),
      agentId: str(e.agentId) || null,
      work: workFrom(e.work),
    },
  ]
}

export function triesOf(p: Stored): Tried[] {
  const tries = records(p.tries)
  if (!tries.length) return []
  const shared = fromRecord(p)
  return tries.flatMap(t => entryFrom({ ...shared, ...t }).map(entry => ({ entry, tie: num(t.tie) })))
}

export function pinTries(p: Stored): void {
  const tries = records(p.tries)
  if (!tries.length) return
  const shared = fromRecord(p)
  p.tries = tries.map(t => ({ ...shared, ...t }))
}

function slimTries(p: Stored): void {
  const shared = new Map(Object.entries(fromRecord(p)).map(([k, v]) => [k, JSON.stringify(v)]))
  p.tries = records(p.tries).map(t => Object.fromEntries(Object.entries(t).filter(([k, v]) => shared.get(k) !== JSON.stringify(v))))
}

export function settleTries(p: Stored): void {
  if (p.status === ProposalStatus.Failed && !isFinal(p)) pinTries(p)
  else slimTries(p)
}

export function withLateTries(now: Stored, late: Stored): Stored {
  pinTries(now)
  pinTries(late)
  const p: Stored = withTries(now, records(late.tries))
  settleTries(p)
  return p
}

export function addTry(p: Stored, entry: SettledApproval | null): void {
  if (!entry && !records(p.tries).length) return
  p.tries = [...records(p.tries), ...(entry ? [entry] : [])]
  settleTries(p)
}

export function recordFrom(e: SettledApproval): Stored {
  const { work, agentId } = e
  const pr = work.mr && parsePrUrl(work.mr.url)
  return {
    id: e.id,
    kind: e.kind,
    status: e.outcome,
    at: e.proposedAt,
    title: e.title,
    key: '',
    session: agentId ?? '',
    claude_session: agentId ?? '',
    pr: { key: '', url: work.mr?.url ?? '', number: pr?.number ?? '', forge: work.forge, repo: work.repo, ref: work.mr?.ref ?? work.branch, title: work.mr?.title ?? '', ...(pr ? { host: pr.repo.host, project: pr.repo.project } : {}) },
    body: e.body,
    ...(e.thread ? { thread: { ...e.thread, url: e.url } } : {}),
    commits: e.commits.map(({ isDropped: _, ...c }) => c),
    branch: work.branch,
    base: work.base,
    worktree: work.worktree,
    result: { ok: e.outcome !== Outcome.Failed, message: e.message, at: e.settledAt, url: e.url, drop: e.commits.filter(c => c.isDropped).map(c => c.sha) },
    isMoved: true,
  }
}
