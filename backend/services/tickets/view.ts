import { Role } from '../../agents/launch.ts'
import { idsOf } from '../../agents/owner.ts'
import { load as settings } from '../../settings/settings.ts'
import { agentsOf, missing, ticketsOfAgents } from './board.ts'
import { type TrailWorld, endedOf, prView } from './trail.ts'
import type { OpenedBy, Tickets } from './open.ts'
import type { PrMonitor } from '../monitors/public.ts'

type SessionTicket = { key: string; url: string | null }

export function openedTickets(k: Pick<Tickets, 'm' | 'svc'>, agents: readonly { id: string; formerIds?: readonly string[] }[], openedBy: OpenedBy): Record<string, SessionTicket[]> {
  const linked = ticketsOfAgents(k.m)
  return Object.fromEntries(
    agents.flatMap(a => {
      const { id } = a
      const keys = new Set(idsOf(a).flatMap(openedBy).map(o => o.ticket).filter(key => key && key !== linked[id]?.key))
      return keys.size ? [[id, [...keys].sort().map(key => ({ key, url: k.svc.url(key) || null }))]] : []
    }),
  )
}

export function ticketsView(k: Tickets, opened: Record<string, SessionTicket[]>, trail: { world: Pick<TrailWorld, 'live' | 'pasts' | 'hosts'>; monitors: (url: string) => PrMonitor[] }) {
  k.svc.agents()
  const { m } = k
  const agentIdOf = (key: string, role: Role): string | null => agentsOf(m, key).find(a => a.role === role)?.agent.id ?? null
  const tickets = m.board ? [...m.board.unassigned.map(x => ({ ...x, lane: 'unassigned' as const })), ...m.board.mine.map(x => ({ ...x, lane: 'mine' as const }))] : []
  return {
    missing: missing(m.setup),
    setup: { env: m.setup.env, envFile: k.envFile, board: m.setup.board, boardName: m.setup.boardName, mcp: m.setup.mcp, check: m.setup.check },
    fetch: m.fetch,
    fetchedAt: m.fetchedAt,
    me: m.me,
    showDone: settings()['tickets.showDone'],
    board: m.board ? { id: m.board.id, name: m.board.name, sprint: m.board.sprint, next: m.board.next ?? null, others: m.board.others, columns: m.board.columns } : null,
    links: m.links,
    sessions: Object.fromEntries(Object.entries(ticketsOfAgents(m)).map(([id, x]) => [id, { ...x, url: k.svc.url(x.key) || null }])),
    opened,
    tickets: tickets.map(x => ({
      ...x,
      isMoving: !!m.moving[x.key],
      startFailed: m.failed[x.key] ?? null,
      agents: { work: agentIdOf(x.key, Role.Work), review: agentIdOf(x.key, Role.Review) },
      pr: prView(m.links[x.key], trail.world.hosts, trail.monitors),
      ended: endedOf(m.links[x.key], trail.world),
    })),
  }
}
