import { prLabel } from '../../../backend/core/pr-label.ts'

type WorkMr = { ref: string; title: string; url: string }
export type Work = { repo: string; forge: string; mr: WorkMr | null; ticket: string; branch: string; base: string; worktree: string; agent: string }
export type NameField = 'mr' | 'ticket' | 'branch'

const NAME_ORDER: NameField[] = ['mr', 'ticket', 'branch']

export const orderOf = (v: unknown): NameField[] =>
  Array.isArray(v) && v.length === NAME_ORDER.length && NAME_ORDER.every(f => v.includes(f)) ? (v as NameField[]) : NAME_ORDER

export const mrName = (mr: WorkMr | null): string => (mr ? `${mr.ref} ${mr.title}`.trim() : '')

const nameOf = (w: Work, f: NameField): string => (f === 'mr' ? mrName(w.mr && { ...w.mr, ref: prLabel(w.mr.ref) }) : f === 'ticket' ? w.ticket : w.branch)

export function namesOf(w: Work, order: readonly NameField[]): { name: string; sub: string } {
  const have = order.map(f => nameOf(w, f)).filter(Boolean)
  return { name: have[0] ?? '', sub: have[1] ?? '' }
}

export const worktreeName = (w: Work): string => {
  const name = w.worktree.replace(/\/+$/, '').split('/').at(-1) ?? ''
  return name && name !== w.branch && name !== w.branch.replaceAll('/', '-') ? name : ''
}

const fill = (a: Work, b: Work): Work => ({
  repo: a.repo || b.repo,
  forge: a.forge || b.forge,
  mr: a.mr ? { ...a.mr, title: a.mr.title || (b.mr?.ref === a.mr.ref ? b.mr.title : ''), url: a.mr.url || (b.mr?.ref === a.mr.ref ? b.mr.url : '') } : b.mr,
  ticket: a.ticket || b.ticket,
  branch: a.branch || b.branch,
  base: a.base || b.base,
  worktree: a.worktree || b.worktree,
  agent: a.agent || b.agent,
})

type Grouped = { work: Work; agentId: string | null }
type WorkItem<T> = { key: string; work: Work; name: string; sub: string; rows: T[] }
type RepoGroup<T> = { repo: string; items: WorkItem<T>[] }

const keyOf = (w: Work, agentId: string | null): string =>
  w.mr ? `mr:${w.mr.ref}` : w.branch ? `branch:${w.branch}` : w.ticket ? `ticket:${w.ticket}` : agentId ? `agent:${agentId}` : 'other'

export function groupWork<T extends Grouped>(list: readonly T[], order: readonly NameField[]): RepoGroup<T>[] {
  const repos = new Map<string, Map<string, WorkItem<T>>>()
  for (const p of list) {
    const items = repos.get(p.work.repo) ?? new Map<string, WorkItem<T>>()
    repos.set(p.work.repo, items)
    const key = keyOf(p.work, p.agentId)
    const same = items.get(key) ?? [...items.values()].find(i => p.work.branch && i.work.branch === p.work.branch && (!i.work.mr || !p.work.mr))
    if (same) {
      same.work = fill(same.work, p.work)
      same.rows.push(p)
    } else items.set(key, { key, work: p.work, name: '', sub: '', rows: [p] })
  }
  const named = [...repos].map(([repo, items]) => ({
    repo,
    items: [...items.values()].map(i => {
      const n = namesOf(i.work, order)
      return { ...i, name: n.name || i.work.agent, sub: n.name ? n.sub : '' }
    }),
  }))
  return [...named.filter(g => g.repo), ...named.filter(g => !g.repo)]
}
