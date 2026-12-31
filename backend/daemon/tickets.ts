import type { History, Past } from '../agents/history.ts'
import { type Agent, MonitorState } from '../agents/classify.ts'
import { agentClients } from '../agents/clients.ts'
import { ROLES, Role } from '../agents/launch.ts'
import { SCOPES, isTesting } from '../core/scope.ts'
import { errorMessage, logger } from '../core/log.ts'
import { t } from '../core/text.ts'
import { fileVersion } from '../core/versions.ts'
import { JIRA_KEYS, type JiraKey, type JiraValues, KeyringMove, jiraLogin, moveToKeyring } from '../settings/env.ts'
import { SaveRefusal, saveLogin } from '../clients/jira/login.ts'
import { load as settings } from '../settings/settings.ts'
import { type TicketsService, ticketsService } from '../services/tickets/service.ts'
import { prefsOf, setupOf, world } from '../services/tickets/ticket-world.ts'
import type { BoardChoice } from '../clients/jira/tracker.ts'
import { STARTING_MS, type TicketsModel, agentsOf, missing, relinked, startModel, ticketOf, ticketsOfAgents } from '../services/tickets/board.ts'
import { CONTEXT_MAX } from '../services/tickets/context.ts'
import { type PrMonitor, type TrailWorld, endedOf, liveOf, pastOf, prView, reviewedUrls } from '../services/tickets/trail.ts'
import { ticketTexts } from '../clients/jira/ticket-text.ts'
import { followPrs } from '../services/tickets/follow.ts'
import { checkoutRemotes, type RemotesOf } from '../clients/forge/agent-prs.ts'
import type { HostResult } from '../clients/forge/prs.ts'
import type { RunRow } from '../services/monitors/rows.ts'
import { type ReopenWorld, Where, reopen, reopenRefusal } from '../services/history.ts'
import { actionBody, agentsPart, type Context } from '../server/context.ts'
import { Problem, bool, conflict, flag, invalid, notFound, objectBody, ok, oneOf, route, str } from '../server/http.ts'
import { RouteScope } from '../server/auth.ts'
import { sameUrl } from '../core/pr-label.ts'
import { forgeCall } from '../clients/forge/call.ts'
import { type Module, type Part, resource } from '../server/module.ts'
import type { Job } from '../core/jobs.ts'
import type { Opened } from '../services/approval-history.ts'

const log = logger('dominusd')

type OpenedBy = (session: string) => readonly Opened[]
export type Tickets = { m: TicketsModel; svc: TicketsService; envFile: string; isOpened: boolean; reviewedBy: (a: Agent) => readonly string[]; ofAgents: () => Record<string, string[]>; url: (key: string) => string }

type TrailSources = { hosts: () => readonly HostResult[]; running: () => readonly RunRow[]; past: History; remotes?: RemotesOf }

const FOLLOW_TICK_MS = 5000

function attachedMonitors(running: readonly RunRow[], url: string): PrMonitor[] {
  const u = sameUrl(url)
  return running.filter(r => r.pr && sameUrl(r.pr.url) === u && r.m.state !== MonitorState.Ended && !r.standIn).map(r => ({ key: r.key, kind: r.kind, state: r.m.state }))
}

function pastsMemo(past: History): (onBoard: ReadonlySet<string>) => Past[] {
  let key = ''
  let pasts: Past[] = []
  return onBoard => {
    const next = `${past.version()}|${[...onBoard].sort().join(',')}`
    if (next !== key) {
      pasts = past.list(onBoard)
      key = next
    }
    return pasts
  }
}

const onBoardOf = (agents: readonly { id: string }[]): Set<string> => new Set(agents.map(a => a.id))

function trailWorld(ctx: Pick<Context, 'agents'>, src: TrailSources, remotes: RemotesOf, pasts = pastsMemo(src.past)): TrailWorld {
  const agents = ctx.agents()
  return { live: liveOf(agents), pasts: pasts(onBoardOf(agents)), hosts: src.hosts(), remotes, now: Date.now() }
}

export function followTicketPrs(ctx: Context, k: Tickets, src: TrailSources): Partial<Module> {
  const remotes = src.remotes ?? checkoutRemotes()
  const pasts = pastsMemo(src.past)
  const follow = followPrs({
    links: () => k.m.links,
    tickets: () => (k.m.board ? [...k.m.board.unassigned, ...k.m.board.mine].map(x => x.key) : []),
    setLinks: links => k.svc.setLinks(links),
    trail: () => trailWorld(ctx, src, remotes, pasts),
    call: forgeCall(),
    log,
    now: Date.now,
  })
  let seen: readonly HostResult[] | null = null
  const jobs: Job[] = [
    {
      name: 'follow ticket prs',
      everyMs: FOLLOW_TICK_MS,
      run: async () => {
        const hosts = src.hosts()
        if (hosts === seen || !Object.keys(k.m.links).length) return
        seen = hosts
        if (await follow.step()) ctx.publish()
      },
    },
  ]
  return { jobs }
}

export function openTickets(ctx: Context, openedBy: OpenedBy): Tickets {
  const w = world(() => ctx.agents(), agentClients(logger('tickets')).start)
  const m = startModel(setupOf(w), prefsOf(settings()))
  const svc = ticketsService(m, w)
  svc.load()
  return { m, svc, envFile: w.envFile, isOpened: false, reviewedBy: a => reviewedUrls(m.links, a), ofAgents: () => agentTickets(m.links, ctx.agents(), openedBy), url: svc.url }
}

export function agentTickets(links: TicketsModel['links'], agents: readonly Agent[], openedBy: OpenedBy): Record<string, string[]> {
  const linked = ticketsOfAgents({ links, agents: [...agents] })
  return Object.fromEntries(
    agents.flatMap(({ id }) => {
      const keys = [...new Set([linked[id]?.key ?? '', ...openedBy(id).map(o => o.ticket)].filter(Boolean))]
      return keys.length ? [[id, keys]] : []
    }),
  )
}

type SessionTicket = { key: string; url: string | null }

export function openedTickets(k: Pick<Tickets, 'm' | 'svc'>, agents: readonly { id: string }[], openedBy: OpenedBy): Record<string, SessionTicket[]> {
  const linked = ticketsOfAgents(k.m)
  return Object.fromEntries(
    agents.flatMap(({ id }) => {
      const keys = new Set(openedBy(id).map(o => o.ticket).filter(key => key && key !== linked[id]?.key))
      return keys.size ? [[id, [...keys].sort().map(key => ({ key, url: k.svc.url(key) || null }))]] : []
    }),
  )
}

function ticketsView(k: Tickets, opened: Record<string, SessionTicket[]>, trail: { world: Pick<TrailWorld, 'live' | 'pasts' | 'hosts'>; monitors: (url: string) => PrMonitor[] }) {
  k.svc.agents()
  const { m } = k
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
      agents: Object.fromEntries(ROLES.map(r => [r, null as string | null]).concat(agentsOf(m, x.key).map(({ role, agent }) => [role, agent.id]))),
      pr: prView(m.links[x.key], trail.world.hosts, trail.monitors),
      ended: endedOf(m.links[x.key], trail.world),
    })),
  }
}

const FIELDS: Record<string, JiraKey> = { site: 'JIRA_SITE', email: 'JIRA_EMAIL', token: 'JIRA_API_TOKEN', kind: 'JIRA_TOKEN_KIND' }

function loginChanges(o: Record<string, unknown>): JiraValues {
  const out: JiraValues = {}
  for (const [field, key] of Object.entries(FIELDS)) {
    if (!(field in o)) continue
    const v = o[field]
    if (v !== null && typeof v !== 'string') throw invalid(field, `${field} is a string, or null to clear it`)
    if (field === 'kind' && v !== null && v !== 'scoped' && v !== 'classic') throw invalid(field, 'kind is scoped or classic')
    out[key] = v
  }
  for (const field of Object.keys(o)) if (!Object.hasOwn(FIELDS, field)) throw invalid(field, `no Jira value ${field}`)
  if (!Object.keys(out).length) throw invalid('body', 'name at least one of site, email, token, kind')
  return out
}

const loginView = (file: string) => {
  const v = jiraLogin({ file })
  return { ...v, fromEnv: v.fromEnv.map(key => Object.keys(FIELDS).find(f => FIELDS[f] === key) ?? key) }
}

export function ticketRoutes(ctx: Context, k: Tickets, src: TrailSources & { openedBy: OpenedBy }, reopenIn: ReopenWorld): Part {
  const found = new Map<string, BoardChoice>()
  const agentsShown = agentsPart(ctx, a => [a.id, a.kind, a.title, a.state])
  const columns = () => (k.m.board ? [...k.m.board.unassigned, ...k.m.board.mine].map(x => x.column) : [])
  const pasts = pastsMemo(src.past)
  const trail = () => {
    const agents = ctx.agents()
    const running = src.running()
    return { world: { live: liveOf(agents), pasts: pasts(onBoardOf(agents)), hosts: src.hosts() }, monitors: (url: string) => attachedMonitors(running, url) }
  }
  const trailShown = () => {
    const t = trail()
    if (!k.m.board) return null
    return [...k.m.board.unassigned, ...k.m.board.mine].map(x => [prView(k.m.links[x.key], t.world.hosts, t.monitors), endedOf(k.m.links[x.key], t.world)])
  }
  const opened = () => openedTickets(k, ctx.agents(), src.openedBy)
  const textOf = ticketTexts(() => k.svc.tracker())
  const resources = [
    resource('/v1/tickets', () => [k.m.fetchedAt, k.m.fetch, k.m.setup, k.m.links, k.m.me?.id ?? '', settings()['tickets.showDone'], agentsShown(), columns(), k.m.moving, k.m.failed, src.past.version(), trailShown(), opened()]),
    resource('/v1/jira', () => [fileVersion(k.envFile), JIRA_KEYS.map(key => !!process.env[key])]),
  ]
  const routes = [
    route('GET', '/v1/jira', RouteScope.Read, () => ok(loginView(k.envFile))),

    route('PUT', '/v1/jira', RouteScope.Admin, async req => {
      const changes = loginChanges(objectBody(await req.body()))
      const saved = await saveLogin(changes, { file: k.envFile, environ: process.env, fetch })
      if (!saved.ok) {
        ctx.log.warn('jira login refused', { why: saved.why, keys: Object.keys(changes), err: saved.err })
        if (saved.why === SaveRefusal.Invalid) throw invalid('body', saved.err)
        throw conflict('jira-refused', t('desktop.api.jiraRefused', { err: saved.err }))
      }
      ctx.log.info('jira login saved', { keys: Object.keys(changes), checked: !!saved.check })
      k.svc.check().catch(err => log.warn('tickets check failed', { err: errorMessage(err) }))
      ctx.publish()
      return ok({ ...loginView(k.envFile), name: saved.check?.ok ? saved.check.name : null })
    }),

    route('POST', '/v1/jira/keyring', RouteScope.Admin, () => {
      const r = moveToKeyring(k.envFile)
      ctx.log.info('jira token moved', { path: k.envFile, result: r })
      if (r === KeyringMove.None) throw conflict('no-token', t('desktop.api.jiraNoFileToken'))
      if (r === KeyringMove.NoKeyring) throw conflict('no-keyring', t('desktop.api.jiraNoKeyring'))
      if (r === KeyringMove.Refused) throw conflict('keyring-refused', t('desktop.api.jiraKeyringRefused'))
      ctx.publish()
      return ok(loginView(k.envFile))
    }),

    route('GET', '/v1/tickets', RouteScope.Read, () => {
      if (!k.isOpened) {
        k.isOpened = true
        const first = missing(k.m.setup).length ? k.svc.check() : k.svc.refresh()
        first.catch(err => log.warn('tickets first read failed', { err: errorMessage(err) }))
      }
      return ok(ticketsView(k, opened(), trail()))
    }),

    route('POST', '/v1/tickets/refresh', RouteScope.Act, req => {
      const fresh = flag(req.query, 'fresh', true)
      return ctx.act(req, 'refresh tickets', { fresh }, async () => actionBody(await (missing(k.m.setup).length ? k.svc.check() : k.svc.refresh({ fresh }))))
    }),

    route('GET', '/v1/tickets/boards', RouteScope.Read, async req => {
      const query = req.query.get('q') ?? ''
      const r = await k.svc.boards(query)
      if (!r.ok) throw conflict('jira-failed', r.err || t('desktop.api.jiraFailed'))
      for (const b of r.value) found.set(b.id, b)
      return ok({ boards: r.value })
    }),

    route('GET', '/v1/tickets/icons', RouteScope.Read, async req => {
      const path = req.query.get('path')
      if (!path) throw invalid('path', 'path is a ticket’s typeIcon or priorityIcon')
      const icon = await k.svc.icon(path)
      if (!icon.ok) throw notFound(t('desktop.api.iconGone'))
      return { status: 200, bytes: icon.value.bytes, type: icon.value.type }
    }),

    route('PUT', '/v1/tickets/board', RouteScope.Act, async req => {
      const o = objectBody(await req.body())
      const id = str(o, 'boardId', { required: true }) ?? ''
      const given = { id, name: str(o, 'name') ?? id, project: str(o, 'project') ?? '' }
      const board = found.get(id) ?? given
      return ctx.act(req, 'pick board', { id }, async () => actionBody(await k.svc.pick(board)))
    }),

    route('POST', '/v1/tickets/{ticketKey}/move', RouteScope.Act, async req => {
      const key = req.params.ticketKey
      if (!ticketOf(k.m.board, key)) throw notFound(t('desktop.api.ticketGone'))
      const o = objectBody(await req.body())
      const column = str(o, 'columnId', { required: true }) ?? ''
      if (!k.m.board?.columns.some(c => c.id === column)) throw invalid('columnId', 'no such column on the board')
      return ctx.act(req, 'move ticket', { id: key, column }, async () => {
        const moving = k.svc.move(key, column)
        ctx.publish()
        return actionBody(await moving)
      })
    }),

    route('GET', '/v1/tickets/{ticketKey}/details', RouteScope.Read, async req => {
      const ticket = ticketOf(k.m.board, req.params.ticketKey)
      if (!ticket) throw notFound(t('desktop.api.ticketGone'))
      const r = await textOf(ticket.key, ticket.updated)
      const points = k.m.board?.pointsField
      return ok(r.ok ? { details: { ...r.value, fields: r.value.fields.filter(f => f.id !== points) }, err: null } : { details: null, err: r.err || t('desktop.api.jiraFailed') })
    }),

    route('GET', '/v1/tickets/{ticketKey}/context', RouteScope.Read, req => {
      const key = req.params.ticketKey
      if (!ticketOf(k.m.board, key)) throw notFound(t('desktop.api.ticketGone'))
      const role = oneOf({ role: req.query.get('role') ?? undefined }, 'role', ROLES, true) as Role
      k.svc.agents()
      return ok({ max: CONTEXT_MAX, chips: k.svc.chips(key, role) })
    }),

    route('POST', '/v1/tickets/{ticketKey}/agents/{role}/reopen', RouteScope.Spawn, async req => {
      const key = req.params.ticketKey
      const role = req.params.role as Role
      if (!ROLES.includes(role)) throw invalid('role', 'role is work or review')
      k.svc.agents()
      if (agentsOf(k.m, key).some(a => a.role === role)) throw conflict('has-agent', t('desktop.api.ticketHasAgent', { role }))
      const link = k.m.links[key]?.[role]
      const p: Past | undefined = link && pastOf(link, src.past.list(onBoardOf(ctx.agents())))
      if (!p) throw notFound(t('desktop.history.gone'))
      const refused = reopenRefusal(p, Where.Same)
      if (refused) throw conflict(refused.code, refused.message)
      return ctx.act(req, 'reopen ticket agent', { id: key, role, past: p.id }, async () => {
        const r = await reopen(reopenIn, p, Where.Same)
        const jobId = r.data?.jobId ?? ''
        const links = r.isOk && jobId ? relinked(k.m.links, key, role, jobId, Date.now()) : null
        if (links) k.svc.setLinks(links)
        ctx.publish()
        return { ...actionBody(r), ...(jobId ? { jobId } : {}) }
      })
    }),

    route('POST', '/v1/tickets/{ticketKey}/agents', RouteScope.Spawn, async req => {
      const key = req.params.ticketKey
      const ticket = k.m.board ? [...k.m.board.unassigned, ...k.m.board.mine].find(x => x.key === key) : undefined
      if (!ticket) throw notFound(t('desktop.api.ticketGone'))
      const o = objectBody(await req.body())
      const role = oneOf(o, 'role', ROLES, true) as Role
      const fix = bool(o, 'isFix') ?? false
      if (role === Role.Work && fix) throw invalid('isFix', 'isFix is for a reviewer')
      const scope = oneOf(o, 'scope', SCOPES)
      if (role === Role.Work && scope) throw invalid('scope', 'scope is for a reviewer')
      const context = str(o, 'context') ?? ''
      if (context.length > CONTEXT_MAX) throw invalid('context', `context is at most ${CONTEXT_MAX} characters`)
      const environmentId = str(o, 'environmentId') ?? ''
      if (environmentId && role === Role.Review && !isTesting(scope ?? settings()['tickets.review.scope'])) throw invalid('environmentId', t('environments.reviewOnly'))
      if (!ctx.state()) throw new Problem(503, 'starting', t('tray.stale.starting'))
      k.svc.agents()
      const has = agentsOf(k.m, key).find(a => a.role === role)
      if (has) throw conflict('has-agent', t('desktop.api.ticketHasAgent', { role }))
      const link = k.m.links[key]?.[role]
      if (link && Date.now() - link.at < STARTING_MS) throw conflict('starting', t('desktop.api.ticketStarting', { role }))
      return ctx.act(req, 'start ticket agent', { id: key, role, contextChars: context.trim().length, ...(scope ? { scope } : {}), ...(environmentId ? { env: environmentId } : {}) }, async () => {
        const r = await k.svc.start(ticket, role, fix, context, environmentId, scope)
        const name = (r.data as { name?: string } | undefined)?.name
        return { ...actionBody(r), ...(name ? { name } : {}) }
      })
    }),
  ]
  return { routes, resources }
}
