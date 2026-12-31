import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { type Proposal, cleanProposal } from '../agents/proposals.ts'
import { parsePrUrl } from '../core/forge.ts'
import { STATE } from '../core/paths.ts'
import { isRecord, num, rec, records, str } from '../core/json.ts'
import type { Logger } from '../core/log.ts'
import { named, prLabel, prRef, sameUrl } from '../core/pr-label.ts'
import { mayReadLater, readStateFile, withFileLock, writeStateFile } from '../core/state-file.ts'
import { fileVersion } from '../core/versions.ts'
import type { Opener } from './monitors/families.ts'
import { By } from './proposals/engine.ts'
import { plainBody } from './proposals/retract.ts'
import type { Stored } from './proposals/types.ts'
import type { ProposalSummary, Work } from './snapshot.ts'

export const APPROVAL_HISTORY = join(STATE, 'approval-history.json')
export const KEEP_MS = 90 * 24 * 3600_000
const MAX_KEPT = 5000
const MAX_TEXT = 20_000

const Outcome = { Done: 'done', Rejected: 'rejected', Failed: 'failed', Handed: 'handed' } as const
type Outcome = (typeof Outcome)[keyof typeof Outcome]
const OUTCOMES: readonly Outcome[] = Object.values(Outcome)
const APPROVERS = [By.User, By.Auto, By.Agent] as const satisfies readonly By[]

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

const outcomeOf = (v: unknown): Outcome | undefined => OUTCOMES.find(o => o === v)
const text = (v: unknown): string => str(v).slice(0, MAX_TEXT)

function openedMr(p: Proposal, url: string): Work['mr'] {
  const opened = parsePrUrl(url)
  return opened ? { ref: prRef(opened.repo.kind, opened.number), title: str(p.pr_title), url } : null
}

export function settledOf(stored: Stored, by: By, summaryOf: (p: Proposal) => ProposalSummary): SettledApproval | null {
  const outcome = outcomeOf(stored.status)
  if (!outcome) return null
  const p = cleanProposal(stored)
  const s = summaryOf(p)
  const result = rec(stored.result)
  const url = str(result.url)
  const dropped = new Set(Array.isArray(result.drop) ? result.drop : [])
  const mr = p.kind === 'open' && outcome === Outcome.Done ? openedMr(p, url) : null
  return {
    id: p.id,
    kind: p.kind,
    outcome,
    by,
    proposedAt: p.at ?? 0,
    settledAt: num(result.at) || (p.at ?? 0),
    title: s.headline ? [s.headline.action, p.kind === 'jira' ? named(s.about.ref, s.about.title) : '', s.headline.detail].filter(Boolean).join(' · ') : s.title,
    message: text(result.message),
    url: url || (p.thread?.url ?? p.pr?.url ?? ''),
    body: text(p.body),
    ...(typeof stored.posted_body === 'string' ? { postedBody: text(stored.posted_body) } : {}),
    isEdited: stored.edited === true,
    thread: p.thread?.body ? { author: p.thread.author ?? '', where: p.thread.where ?? '', body: text(p.thread.body) } : null,
    commits: (p.commits ?? []).map(c => ({ sha: str(c.sha), subject: str(c.subject), added: num(c.added), removed: num(c.removed), isDropped: dropped.has(c.sha) })),
    agentId: p.claude_session || null,
    work: workFrom(mr ? { ...s.work, mr } : s.work),
  }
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
      by: APPROVERS.find(b => b === e.by) ?? By.User,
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

const parse = (v: unknown): SettledApproval[] => records(rec(v).approvals).flatMap(entryFrom)

const matches = (e: SettledApproval, q: string): boolean => {
  const { work: w } = e
  if (e.id === q) return true
  return [e.title, e.message, e.body, e.outcome, w.repo, w.mr?.ref, w.mr && `${prLabel(w.mr.ref)} ${w.mr.title}`, w.ticket, w.branch, w.agent, ...e.commits.map(c => c.subject)].some(s => s?.toLowerCase().includes(q))
}

function workKeys({ work: w, agentId }: SettledApproval): string[] {
  const keys = [w.mr && `mr:${w.mr.ref}`, w.branch && `branch:${w.branch}`].filter(Boolean)
  const all = keys.length ? keys : [w.ticket ? `ticket:${w.ticket}` : `agent:${agentId ?? ''}`]
  return all.map(k => `${w.repo}/${k}`)
}

function wholeWork(found: readonly SettledApproval[], limit: number): SettledApproval[] {
  const seen = new Set<string>()
  return found.filter((e, i) => {
    const keys = workKeys(e)
    if (i >= limit && !keys.some(k => seen.has(k))) return false
    for (const k of keys) seen.add(k)
    return true
  })
}

export type Opened = { url: string; ticket: string; at: number }
export type LinkedPr = Omit<Opened, 'at'> & { title: string }

const didOpen = (e: SettledApproval): e is SettledApproval & { agentId: string } => e.kind === 'open' && e.outcome === Outcome.Done && Boolean(e.agentId && e.url)

function openedIn(all: readonly SettledApproval[]): Map<string, Opened[]> {
  const out = new Map<string, Opened[]>()
  for (const e of all) {
    if (!didOpen(e)) continue
    out.set(e.agentId, [...(out.get(e.agentId) ?? []), { url: e.url, ticket: e.work.ticket, at: e.settledAt }])
  }
  return out
}

function openersIn(all: readonly SettledApproval[]): Map<string, Opener[]> {
  const out = new Map<string, Opener[]>()
  for (const e of all) {
    if (!didOpen(e)) continue
    const key = sameUrl(e.url)
    out.set(key, [...(out.get(key) ?? []), { session: e.agentId, agent: e.work.agent, ticket: e.work.ticket, title: e.work.mr?.title ?? '' }])
  }
  return out
}

function linkedIn(all: readonly SettledApproval[]): Map<string, LinkedPr[]> {
  const out = new Map<string, LinkedPr[]>()
  for (const e of all) {
    if (!e.agentId || e.outcome !== Outcome.Done || (e.kind !== 'open' && e.kind !== 'push')) continue
    const url = e.work.mr?.url || (e.kind === 'open' ? e.url : '')
    if (url) out.set(e.agentId, [...(out.get(e.agentId) ?? []), { url, ticket: e.work.ticket, title: e.work.mr?.title ?? '' }])
  }
  return out
}

function prKey(url: string): string {
  const pr = parsePrUrl(url)
  return pr ? `${pr.repo.host}/${pr.repo.project}/${pr.number}`.toLowerCase() : ''
}

function postedIn(all: readonly SettledApproval[], url: string): ReadonlySet<string> {
  const key = prKey(url)
  return new Set(key ? all.filter(e => e.kind === 'comment' && e.outcome === Outcome.Done && prKey(e.url) === key).map(e => plainBody(e.postedBody ?? e.body)) : [])
}

type ApprovalHistoryWorld = { file: string; log: Pick<Logger, 'warn' | 'info'>; now?: () => number }

export type ApprovalHistory = {
  isNew: () => boolean
  add: (entries: readonly SettledApproval[]) => void
  list: (q?: string, limit?: number, isWhole?: boolean, agentId?: string) => { approvals: SettledApproval[]; total: number }
  openedBy: (session: string) => readonly Opened[]
  openersOf: (url: string) => readonly Opener[]
  linkedTo: (session: string) => readonly LinkedPr[]
  postedOn: (url: string) => ReadonlySet<string>
  version: () => string
}

export function approvalHistory(w: ApprovalHistoryWorld): ApprovalHistory {
  const now = w.now ?? Date.now
  let isLater = false
  let unsaved: SettledApproval[] = []
  let cached: { version: string; all: SettledApproval[]; opened: Map<string, Opened[]>; openers: Map<string, Opener[]>; linked: Map<string, LinkedPr[]> } | null = null

  const kept = (all: readonly SettledApproval[]): SettledApproval[] => {
    const since = now() - KEEP_MS
    return all.filter(e => e.settledAt >= since)
  }

  function current() {
    const version = fileVersion(w.file)
    if (cached?.version !== version) {
      const all = readStateFile({ file: w.file, parse, ...(isLater ? {} : { log: w.log }), unreadable: 'approval history unreadable' })
      isLater = mayReadLater(w.file)
      cached = { version: isLater ? 'later' : version, all, opened: openedIn(all), openers: openersIn(all), linked: linkedIn(all) }
    }
    return cached
  }
  const read = (): SettledApproval[] => current().all

  return {
    isNew: () => !existsSync(w.file),
    add: entries => {
      unsaved = [...entries, ...unsaved]
      withFileLock(w.file, () => {
        cached = null
        const approvals = kept([...unsaved, ...read()])
          .sort((a, b) => b.settledAt - a.settledAt)
          .slice(0, MAX_KEPT)
        writeStateFile(w.file, { v: 1, approvals })
        unsaved = []
      })
    },
    list: (q = '', limit = MAX_KEPT, isWhole = false, agentId) => {
      const needle = q.trim().toLowerCase()
      const found = kept(read()).filter(e => (agentId === undefined || e.agentId === agentId) && (!needle || matches(e, needle)))
      return { approvals: isWhole ? wholeWork(found, limit) : found.slice(0, limit), total: found.length }
    },
    openedBy: session => current().opened.get(session) ?? [],
    openersOf: url => current().openers.get(sameUrl(url)) ?? [],
    linkedTo: session => current().linked.get(session) ?? [],
    postedOn: url => postedIn(read(), url),
    version: () => fileVersion(w.file),
  }
}
