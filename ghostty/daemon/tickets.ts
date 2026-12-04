// Tickets: your Jira board's sprint, split into Unassigned and Mine, and
// starting a worker, reviewer or tester on a ticket. dominusd keeps the one
// board (services/tickets/board.ts) and runs the ticket services on it
// (services/tickets/effects.ts); the Alt+J popup and the desktop app read it
// and act on it through these routes.

import { setTimeout as sleep } from 'node:timers/promises'
import { ROLES, type Role } from '../agents/launch.ts'
import { errorMessage, logger } from '../core/log.ts'
import { t } from '../core/text.ts'
import { load as settings } from '../settings/settings.ts'
import { prefsOf, setupOf, ticketsEffects, world } from '../services/tickets/effects.ts'
import type { BoardChoice } from '../services/tickets/tracker.ts'
import { type Act, type Note, type TicketsState, agentsOf, missing, start } from '../services/tickets/board.ts'
import { type ActionResult, type Context, noteResult } from './context.ts'
import { type Route, bool, conflict, invalid, notFound, objectBody, ok, oneOf, route, str } from './http.ts'

const log = logger('dominusd')
// How long a role just started counts as on its way while the watch hasn't
// listed its agent yet.
const STARTING_MS = 30_000

export type Tickets = { s: TicketsState; fx: ReturnType<typeof ticketsEffects>; envFile: string; isOpened: boolean }

export function openTickets(ctx: Context): Tickets {
  const w = world(() => ctx.agents())
  const s = start(setupOf(w), prefsOf(settings()))
  const fx = ticketsEffects(s, { ...w, draw: () => {} })
  fx.load()
  return { s, fx, envFile: w.envFile, isOpened: false }
}

// One act's result, from the notes it set itself: another client's act at
// the same time sets its own, so neither reads the other's.
async function runAct(k: Tickets, act: Act): Promise<ActionResult> {
  let said: Note | null = null
  k.fx.agents()
  await k.fx.run(act, n => void (said = n))
  // A pick starts a fetch it doesn't wait for, and a refresh while one runs
  // joins it: the result is the board's.
  if (act.do !== 'start') for (let i = 0; i < 300 && k.s.fetch.state === 'loading'; i++) await sleep(100)
  const n = said as Note | null
  return n ? noteResult(n) : { isOk: k.s.fetch.state !== 'failed', message: k.s.fetch.err ?? '' }
}

export function ticketsView(k: Tickets) {
  k.fx.agents()
  const { s } = k
  const tickets = s.board ? [...s.board.unassigned.map(x => ({ ...x, lane: 'unassigned' as const })), ...s.board.mine.map(x => ({ ...x, lane: 'mine' as const }))] : []
  return {
    missing: missing(s.setup),
    // Whether each .env key is set, never its value.
    setup: { env: s.setup.env, envFile: k.envFile, board: s.setup.board, team: s.setup.team, mcp: s.setup.mcp, check: s.setup.check },
    fetch: s.fetch,
    fetchedAt: s.fetchedAt,
    me: s.me,
    showDone: s.prefs.showDone,
    board: s.board ? { id: s.board.id, name: s.board.name, sprint: s.board.sprint, next: s.board.next ?? null, others: s.board.others, columns: s.board.columns } : null,
    // Each ticket's agents by role, as the sessions they were started as.
    links: s.links,
    tickets: tickets.map(x => ({
      ...x,
      agents: Object.fromEntries(ROLES.map(r => [r, null as string | null]).concat(agentsOf(s, x.key).map(({ role, agent }) => [role, agent.id]))),
    })),
  }
}

export function ticketRoutes(ctx: Context, k: Tickets): Route[] {
  // Boards a search found, by id, with the search that found them, for a
  // pick that names only the id.
  const found = new Map<string, { board: BoardChoice; query: string }>()
  // The board, which a refresh from any client or the timer changes, and
  // each ticket's agents, which starts change.
  ctx.resource('/v1/tickets', () => [k.s.fetchedAt, k.s.fetch, k.s.setup, k.s.links, k.s.me?.id ?? '', k.s.prefs.showDone, ctx.state()?.at ?? 0])
  return [
    route('GET', '/v1/tickets', 'read', () => {
      // The first look does what opening Alt+J does: the setup check while
      // something is missing, else a read of the board. Not at startup, so
      // Jira isn't asked until someone looks.
      if (!k.isOpened) {
        k.isOpened = true
        const first = missing(k.s.setup).length ? k.fx.check() : k.fx.refresh()
        first.catch(err => log.warn('tickets first read failed', { err: errorMessage(err) }))
      }
      return ok(ticketsView(k))
    }),

    // fresh=false keeps the board's columns and sprint, which are kept 15
    // minutes, and asks only for the tickets: what a timed refresh wants.
    route('POST', '/v1/tickets/refresh', 'act', req => {
      const fresh = req.query.get('fresh') !== 'false'
      return ctx.act(req, 'refresh tickets', { fresh }, () => runAct(k, missing(k.s.setup).length ? { do: 'check' } : { do: 'refresh', fresh }))
    }),

    // Each caller's search is its own: two at once (a keystroke each) don't
    // answer with each other's boards.
    route('GET', '/v1/tickets/boards', 'read', async req => {
      const query = req.query.get('q') ?? ''
      const r = await k.fx.boards(query)
      if (!r.ok) throw conflict('jira-failed', r.err || t('desktop.api.jiraFailed'))
      for (const b of r.value) found.set(b.id, { board: b, query })
      return ok({ boards: r.value })
    }),

    route('PUT', '/v1/tickets/board', 'act', async req => {
      const o = objectBody(await req.body())
      const id = str(o, 'boardId', { required: true }) ?? ''
      const had = found.get(id)
      const board = had?.board ?? { id, name: str(o, 'name') ?? id, project: str(o, 'project') ?? '' }
      return ctx.act(req, 'pick board', { id }, () => runAct(k, { do: 'pick', board, query: had?.query ?? '' }))
    }),

    route('POST', '/v1/tickets/{ticketKey}/agents', 'act', async req => {
      const key = req.params.ticketKey
      const ticket = k.s.board ? [...k.s.board.unassigned, ...k.s.board.mine].find(x => x.key === key) : undefined
      if (!ticket) throw notFound(t('desktop.api.ticketGone'))
      const o = objectBody(await req.body())
      const role = oneOf(o, 'role', ROLES, true) as Role
      const fix = bool(o, 'isFix') ?? false
      if (role === 'work' && fix) throw invalid('isFix', 'isFix is for a reviewer or tester')
      const has = agentsOf(k.s, key).find(a => a.role === role)
      if (has) throw conflict('has-agent', t('desktop.api.ticketHasAgent', { role }))
      // One started moments ago isn't listed yet (the watch finds its job
      // within seconds): its link says it's on its way, and a second click,
      // from here or another client, would start another.
      const link = k.s.links[key]?.[role]
      if (link && Date.now() - link.at < STARTING_MS) throw conflict('starting', t('desktop.api.ticketStarting', { role }))
      return ctx.act(req, 'start ticket agent', { id: key, role }, () => runAct(k, { do: 'start', ticket, role, fix }))
    }),
  ]
}
