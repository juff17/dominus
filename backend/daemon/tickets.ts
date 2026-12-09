// Tickets: your Jira board's sprint, split into Unassigned and Mine, and
// starting a worker, reviewer or tester on a ticket. dominusd keeps the one
// board (services/tickets/board.ts, its model) and runs the ticket service on
// it (services/tickets/service.ts), whose every action answers with a Result;
// the desktop app reads it and acts on it through these routes.

import { ROLES, type Role } from '../agents/launch.ts'
import { errorMessage, logger } from '../core/log.ts'
import { t } from '../core/text.ts'
import { load as settings } from '../settings/settings.ts'
import { type TicketsService, prefsOf, setupOf, ticketsService, world } from '../services/tickets/service.ts'
import type { BoardChoice } from '../services/tickets/tracker.ts'
import { type TicketsModel, agentsOf, missing, startModel, ticketOf, ticketsOfAgents } from '../services/tickets/board.ts'
import { actionBody, agentsPart, type Context } from './context.ts'
import { Problem, type Route, bool, conflict, invalid, notFound, objectBody, ok, oneOf, route, str } from './http.ts'

const log = logger('dominusd')
// How long a role just started counts as on its way while the watch hasn't
// listed its agent yet.
const STARTING_MS = 30_000

export type Tickets = { m: TicketsModel; svc: TicketsService; envFile: string; isOpened: boolean }

export function openTickets(ctx: Context): Tickets {
  const w = world(() => ctx.agents())
  const m = startModel(setupOf(w), prefsOf(settings()))
  const svc = ticketsService(m, w)
  svc.load()
  return { m, svc, envFile: w.envFile, isOpened: false }
}

export function ticketsView(k: Tickets) {
  k.svc.agents()
  const { m } = k
  const tickets = m.board ? [...m.board.unassigned.map(x => ({ ...x, lane: 'unassigned' as const })), ...m.board.mine.map(x => ({ ...x, lane: 'mine' as const }))] : []
  return {
    missing: missing(m.setup),
    // Whether each .env key is set, never its value.
    setup: { env: m.setup.env, envFile: k.envFile, board: m.setup.board, team: m.setup.team, mcp: m.setup.mcp, check: m.setup.check },
    fetch: m.fetch,
    fetchedAt: m.fetchedAt,
    me: m.me,
    // As Settings say now, not as at the last read of the board.
    showDone: settings()['tickets.showDone'],
    board: m.board ? { id: m.board.id, name: m.board.name, sprint: m.board.sprint, next: m.board.next ?? null, others: m.board.others, columns: m.board.columns } : null,
    // Each ticket's agents by role, as the sessions they were started as.
    links: m.links,
    // The ticket each listed agent was started on, by agent id, whether or
    // not the board shows that ticket: a session's Jira button.
    sessions: Object.fromEntries(Object.entries(ticketsOfAgents(m)).map(([id, x]) => [id, { ...x, url: k.svc.url(x.key) || null }])),
    tickets: tickets.map(x => ({
      ...x,
      // Dragged to its column, and Jira hasn't answered yet.
      isMoving: !!m.moving[x.key],
      agents: Object.fromEntries(ROLES.map(r => [r, null as string | null]).concat(agentsOf(m, x.key).map(({ role, agent }) => [role, agent.id]))),
    })),
  }
}

export function ticketRoutes(ctx: Context, k: Tickets): Route[] {
  // Boards a search found, by id, with the search that found them, for a
  // pick that names only the id.
  const found = new Map<string, { board: BoardChoice; query: string }>()
  // The board, which a refresh from any client or the timer changes, and
  // each ticket's agents, which starts change.
  // Settings' showDone too, which can change between reads of the board.
  const agentsShown = agentsPart(ctx, a => [a.id, a.kind, a.title, a.state])
  // Each card's column and the moves under way, which a drag changes
  // between reads.
  const columns = () => (k.m.board ? [...k.m.board.unassigned, ...k.m.board.mine].map(x => x.column) : [])
  ctx.resource('/v1/tickets', () => [k.m.fetchedAt, k.m.fetch, k.m.setup, k.m.links, k.m.me?.id ?? '', settings()['tickets.showDone'], agentsShown(), columns(), k.m.moving])
  return [
    route('GET', '/v1/tickets', 'read', () => {
      // The first look runs the setup check while something is missing,
      // else a read of the board. Not at startup, so
      // Jira isn't asked until someone looks.
      if (!k.isOpened) {
        k.isOpened = true
        const first = missing(k.m.setup).length ? k.svc.check() : k.svc.refresh()
        first.catch(err => log.warn('tickets first read failed', { err: errorMessage(err) }))
      }
      return ok(ticketsView(k))
    }),

    // fresh=false keeps the board's columns and sprint, which are kept 15
    // minutes, and asks only for the tickets: what a timed refresh wants.
    route('POST', '/v1/tickets/refresh', 'act', req => {
      const fresh = req.query.get('fresh') !== 'false'
      return ctx.act(req, 'refresh tickets', { fresh }, async () => actionBody(await (missing(k.m.setup).length ? k.svc.check() : k.svc.refresh({ fresh }))))
    }),

    // Each caller's search is its own: two at once (a keystroke each) don't
    // answer with each other's boards.
    route('GET', '/v1/tickets/boards', 'read', async req => {
      const query = req.query.get('q') ?? ''
      const r = await k.svc.boards(query)
      if (!r.ok) throw conflict('jira-failed', r.err || t('desktop.api.jiraFailed'))
      for (const b of r.value) found.set(b.id, { board: b, query })
      return ok({ boards: r.value })
    }),

    route('PUT', '/v1/tickets/board', 'act', async req => {
      const o = objectBody(await req.body())
      const id = str(o, 'boardId', { required: true }) ?? ''
      const had = found.get(id)
      const board = had?.board ?? { id, name: str(o, 'name') ?? id, project: str(o, 'project') ?? '' }
      return ctx.act(req, 'pick board', { id }, async () => actionBody(await k.svc.pick(board, had?.query ?? '')))
    }),

    // Your own drag, so it moves the ticket at once rather than waiting in
    // Approvals. The card shows in its new column while Jira answers.
    route('POST', '/v1/tickets/{ticketKey}/move', 'act', async req => {
      const key = req.params.ticketKey
      if (!ticketOf(k.m.board, key)) throw notFound(t('desktop.api.ticketGone'))
      const o = objectBody(await req.body())
      const column = str(o, 'columnId', { required: true }) ?? ''
      if (!k.m.board?.columns.some(c => c.id === column)) throw invalid('columnId', 'no such column on the board')
      return ctx.act(req, 'move ticket', { id: key, column }, async () => {
        const moving = k.svc.move(key, column)
        // Shown in its new column now, not once Jira answers.
        ctx.publish()
        return actionBody(await moving)
      })
    }),

    route('POST', '/v1/tickets/{ticketKey}/agents', 'spawn', async req => {
      const key = req.params.ticketKey
      const ticket = k.m.board ? [...k.m.board.unassigned, ...k.m.board.mine].find(x => x.key === key) : undefined
      if (!ticket) throw notFound(t('desktop.api.ticketGone'))
      const o = objectBody(await req.body())
      const role = oneOf(o, 'role', ROLES, true) as Role
      const fix = bool(o, 'isFix') ?? false
      if (role === 'work' && fix) throw invalid('isFix', 'isFix is for a reviewer or tester')
      if (!ctx.state()) throw new Problem(503, 'starting', t('tray.stale.starting'))
      k.svc.agents()
      const has = agentsOf(k.m, key).find(a => a.role === role)
      if (has) throw conflict('has-agent', t('desktop.api.ticketHasAgent', { role }))
      // One started moments ago isn't listed yet (the watch finds its job
      // within seconds): its link says it's on its way, and a second click,
      // from here or another client, would start another.
      const link = k.m.links[key]?.[role]
      if (link && Date.now() - link.at < STARTING_MS) throw conflict('starting', t('desktop.api.ticketStarting', { role }))
      return ctx.act(req, 'start ticket agent', { id: key, role }, async () => {
        const r = await k.svc.start(ticket, role, fix)
        const name = (r.data as { name?: string } | undefined)?.name
        return { ...actionBody(r), ...(name ? { name } : {}) }
      })
    }),
  ]
}
