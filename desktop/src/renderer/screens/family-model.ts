import type { AgentRole } from '../../../../backend/agents/roles.ts'
import { sameUrl } from '../../../../backend/core/pr-label.ts'
import type { PrFamily } from '../../../../backend/services/monitors/families.ts'
import type { Agent, AgentPr, Monitor } from '../api.ts'
import type { Pr } from './monitors.tsx'
import { ROLE_LABEL } from './role-model.ts'
import { type Line, type TicketPr, approvals, branchText, checksText } from './ticket-trail.ts'
import { STATE } from '../states.ts'

export type Member = Omit<PrFamily['agents'][number], 'part'> & { part: PrFamily['agents'][number]['part'] | null }
export type PrNode = { family: PrFamily; agents: Member[] }
type TicketNode = { key: string; agents: Member[]; prs: PrNode[] }
export type Tree = { tickets: TicketNode[]; prs: PrNode[] }
type Own = { tickets: readonly string[]; prs: readonly AgentPr[] }
type Known = Pick<Agent, 'id' | 'title' | 'role' | 'tickets'>

const isOn = (f: PrFamily, id: string): boolean => f.agents.some(a => a.id === id)

function ownOnly(prs: readonly AgentPr[], families: readonly PrFamily[]): PrFamily[] {
  const keys = new Set(families.map(f => f.key))
  return prs.filter(p => !keys.has(sameUrl(p.url))).map(p => ({ key: sameUrl(p.url), url: p.url, forge: p.forge, repo: p.repo, ref: p.ref, title: p.title, state: p.state ?? 'unknown', ticket: '', agents: [] }))
}

export function treeOf(id: string, own: Own, families: readonly PrFamily[], agents: readonly Known[]): Tree {
  const mine = [...families.filter(f => isOn(f, id)), ...ownOnly(own.prs, families)]
  const keys = [...new Set([...own.tickets, ...mine.map(f => f.ticket)].filter(Boolean))]
  const shown = [...mine, ...families.filter(f => !mine.includes(f) && keys.includes(f.ticket))]
  const lifted = new Map<string, Member[]>(
    keys.map(key => {
      const prs = shown.filter(f => f.ticket === key)
      const spans = new Map(prs.flatMap(f => f.agents).filter(a => shown.filter(f => isOn(f, a.id)).length > 1 && shown.every(f => !isOn(f, a.id) || f.ticket === key)).map(a => [a.id, a]))
      const apart = agents.filter(a => a.tickets?.includes(key) && !shown.some(f => isOn(f, a.id))).map((a): Member => ({ id: a.id, title: a.title, role: a.role ?? null, part: null, isLive: true }))
      return [key, [...spans.values(), ...apart]]
    }),
  )
  const node = (family: PrFamily): PrNode => {
    const above = new Set((lifted.get(family.ticket) ?? []).map(a => a.id))
    return { family, agents: family.agents.filter(a => !above.has(a.id)) }
  }
  return {
    tickets: keys.map(key => ({ key, agents: lifted.get(key) ?? [], prs: shown.filter(f => f.ticket === key).map(node) })),
    prs: shown.filter(f => !f.ticket).map(node),
  }
}

type Ask = { agentId: string | null; work: { mr: { url: string } | null } }
export type Waits<P extends Ask> = { under: Map<string, P[]>; loose: P[] }

export const rowKey = (node: string, id: string): string => `${node} ${id}`

export function placeWaits<P extends Ask>(id: string, tree: Tree, proposals: readonly P[]): Waits<P> {
  const ofPr = ({ family, agents }: PrNode) => agents.map(a => ({ key: rowKey(family.key, a.id), id: a.id, pr: sameUrl(family.url) }))
  const rows = [...tree.tickets.flatMap(t => [...t.agents.map(a => ({ key: rowKey(t.key, a.id), id: a.id, pr: '' })), ...t.prs.flatMap(ofPr)]), ...tree.prs.flatMap(ofPr)]
  const under = new Map<string, P[]>()
  const loose: P[] = []
  for (const p of proposals) {
    const own = rows.filter(r => r.id === p.agentId)
    const pr = p.work.mr && sameUrl(p.work.mr.url)
    const row = own.find(r => r.pr === pr) ?? own[0]
    if (row) under.set(row.key, [...(under.get(row.key) ?? []), p])
    else if (p.agentId === id) loose.push(p)
  }
  return { under, loose }
}

const PART_LABEL = { author: 'Author', reviewer: 'Reviewer', watcher: 'Monitor' } as const

export function memberLabel({ role, part }: { role: AgentRole | null; part: Member['part'] }): string {
  if (role && role !== 'new') return ROLE_LABEL[role]
  return part ? PART_LABEL[part] : role ? ROLE_LABEL[role] : 'Session'
}

type Look = 'needs' | 'working' | 'done' | 'idle' | 'stopped' | 'watching' | 'stale' | 'ended'
type Seen = Pick<Agent, 'state' | 'isStopped' | 'since' | 'stateSince' | 'monitors'>

export const liveMonitors = (a: Pick<Agent, 'monitors'>): Monitor[] => a.monitors.filter(m => m.state !== 'ended')

export function watchOf(a: Pick<Agent, 'monitors'>): Monitor | undefined {
  const live = liveMonitors(a)
  return live.find(m => m.kind === 'pr-babysit') ?? live[0]
}

export const isWatching = (m: Pick<Member, 'part' | 'isPast'>): boolean => m.part === 'watcher' && !m.isPast

export function memberState(m: Pick<Member, 'part' | 'isPast'>, a: Seen | undefined, waits: number, ago: (at: number) => string): { look: Look; text: string } {
  if (!a) return { look: 'ended', text: STATE.ended.name }
  if (waits) return { look: 'needs', text: `${waits} to approve` }
  if (a.isStopped) return { look: 'stopped', text: STATE.stopped.name }
  if (a.state === 'needs') return { look: 'needs', text: STATE.needs.name }
  const watch = isWatching(m) ? watchOf(a) : undefined
  if (watch?.state === 'action') return { look: 'needs', text: STATE.needs.name }
  if (watch?.state === 'stale') return { look: 'stale', text: STATE.stale.name }
  if (watch) return { look: 'watching', text: STATE.watching.name }
  if (a.state === 'working') return { look: 'working', text: STATE.working.name }
  return { look: a.state, text: `${STATE[a.state].name} ${ago(a.since)}`.trim() }
}

const reviewsOf = (p: Pick<Pr, 'reviews'>) => ({ approvedBy: p.reviews.approvedBy ?? [], required: p.reviews.required ?? 0, changes: p.reviews.changes ?? false })

export type Facts = { checks: Line; reviews: Line; branch: Line | null }

export function factsOf(p: Pick<Pr, 'pipeline' | 'reviews' | 'branch'>): Facts {
  const pipeline = { job: '', done: 0, total: 0, ...p.pipeline } as NonNullable<TicketPr['pipeline']>
  const reviews = reviewsOf(p)
  const sub = 'var(--sub)'
  const isKnown = p.branch.state === 'ok' || p.branch.state === 'behind' || p.branch.state === 'conflict'
  const where = { hasConflict: p.branch.state === 'conflict', behind: p.branch.state === 'behind' ? (p.branch.behind ?? 0) : null } as TicketPr
  return {
    checks: p.pipeline.state === 'none' ? { text: 'no checks', color: sub } : checksText(pipeline),
    reviews: reviews.changes ? { text: 'changes asked', color: 'var(--warn)' } : { text: approvals(reviews), color: sub },
    branch: isKnown ? branchText(where) : null,
  }
}

export function troubleOf(f: Facts | null): Line | null {
  if (f?.branch?.color === 'var(--danger)') return f.branch
  return f?.reviews.color === 'var(--warn)' ? f.reviews : null
}
