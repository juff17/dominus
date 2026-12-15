import { type NameField, type Work, fill, namesOf } from '../worknames.ts'

export type Outcome = 'done' | 'rejected' | 'failed' | 'handed'
export type SettledApproval = {
  id: string
  kind: string
  outcome: Outcome
  by: 'user' | 'auto' | 'agent'
  proposedAt: number
  settledAt: number
  title: string
  message: string
  url: string
  body: string
  isEdited: boolean
  thread: { author: string; where: string; body: string } | null
  commits: { sha: string; subject: string; added: number; removed: number; isDropped: boolean }[]
  agentId: string | null
  work: Work
}
export type ApprovalPage = { approvals: SettledApproval[]; total: number }

type WorkMr = NonNullable<Work['mr']>
type Linked = { name: string; work: Work; prs: WorkMr[]; events: SettledApproval[] }
export type Row = { key: string; name: string; ticket: string; e: SettledApproval; linked: Linked }

export const eventKey = (e: SettledApproval): string => `${e.id}:${e.settledAt}`

const SHARED = new Set(['main', 'master', 'develop', 'trunk'])
const mrKey = (w: Work, mr: WorkMr): string => `mr:${mr.url || w.repo + mr.ref}`

function linksOf(e: SettledApproval): string[] {
  const w = e.work
  const isItsBranch = !w.mr || e.kind === 'push' || e.kind === 'open'
  return [w.ticket ? `ticket:${w.ticket}` : '', w.mr ? mrKey(w, w.mr) : '', w.branch && isItsBranch && w.branch !== w.base && !SHARED.has(w.branch) ? `branch:${w.repo}/${w.branch}` : ''].filter(Boolean)
}

function groupsOf(approvals: readonly SettledApproval[]): SettledApproval[][] {
  const byLink = new Map<string, SettledApproval[]>()
  const groups = new Set<SettledApproval[]>()
  const loose: SettledApproval[] = []
  for (const e of approvals) {
    const links = linksOf(e)
    if (!links.length) {
      loose.push(e)
      continue
    }
    const old = new Set(links.flatMap(l => (byLink.has(l) ? [byLink.get(l) as SettledApproval[]] : [])))
    const group = [...[...old].flat(), e]
    for (const g of old) groups.delete(g)
    groups.add(group)
    for (const l of group.flatMap(linksOf)) byLink.set(l, group)
  }
  const linked = [...groups]
  const bySession = new Map<string, SettledApproval[]>()
  for (const e of loose) {
    const own = e.agentId ? linked.filter(g => g.some(x => x.agentId === e.agentId)) : []
    if (own.length === 1) own[0].push(e)
    else bySession.set(e.agentId ?? e.id, [...(bySession.get(e.agentId ?? e.id) ?? []), e])
  }
  return [...linked, ...bySession.values()]
}

function linkedOf(group: readonly SettledApproval[], order: readonly NameField[]): Linked {
  const events = [...group].sort((a, b) => b.settledAt - a.settledAt)
  const prs = new Map<string, WorkMr>()
  for (const { work: w } of events) {
    if (!w.mr) continue
    const was = prs.get(mrKey(w, w.mr))
    prs.set(mrKey(w, w.mr), was?.title ? was : w.mr)
  }
  const work = events.map(e => e.work).reduce(fill)
  const name = (prs.size > 1 && work.ticket) || namesOf(work, order).name || work.agent || 'Other'
  return { name, work, prs: [...prs.values()], events }
}

function rowOf(e: SettledApproval, linked: Linked, order: readonly NameField[]): Row {
  const { work: w } = e
  const own = w.mr
  const mr = own ? (linked.prs.find(p => mrKey(w, p) === mrKey(w, own)) ?? own) : linked.prs.length === 1 ? linked.prs[0] : null
  const ticket = w.ticket || linked.work.ticket
  return { key: eventKey(e), name: namesOf({ ...w, mr, ticket }, order).name || linked.name, ticket, e, linked }
}

export function historyRows(approvals: readonly SettledApproval[], order: readonly NameField[]): Row[] {
  return groupsOf(approvals)
    .map(g => linkedOf(g, order))
    .flatMap(linked => linked.events.map(e => rowOf(e, linked, order)))
    .sort((a, b) => b.e.settledAt - a.e.settledAt)
}

const APPROVED: Record<SettledApproval['by'], string> = { user: 'Approved by you', auto: 'Approved by a setting', agent: 'Approved by its agent' }

export function verdictOf(e: Pick<SettledApproval, 'outcome' | 'by'>): string {
  if (e.outcome === 'rejected') return 'Rejected by you'
  if (e.outcome === 'failed') return `${APPROVED[e.by]}, then failed`
  if (e.outcome === 'handed') return `${APPROVED[e.by]}, handed to its session`
  return APPROVED[e.by]
}

const NOT_DONE: Record<string, string> = { push: 'Nothing was pushed.', open: 'Nothing was pushed or opened.', retry: 'The job was not run.', manual: 'The job was not run.', deploy: 'Nothing was deployed.', move: 'The commits stayed where they were.', worktree: 'The worktree was kept.' }

export const resultOf = (e: Pick<SettledApproval, 'outcome' | 'kind' | 'message'>): string => (e.outcome === 'rejected' ? (NOT_DONE[e.kind] ?? 'Nothing was posted.') : e.message)

const DAY_MS = 24 * 3600_000
const midnight = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0)

export function whenOf(ms: number, now = Date.now(), locale?: string): string {
  const at = new Date(ms)
  const time = at.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  const days = Math.round((midnight(now) - midnight(ms)) / DAY_MS)
  if (days <= 0) return `Today ${time}`
  const day = days < 7 ? at.toLocaleDateString(locale, { weekday: 'short' }) : at.toLocaleDateString(locale, { month: 'short', day: 'numeric' })
  return `${day} ${time}`
}
