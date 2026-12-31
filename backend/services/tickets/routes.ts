import type { Past } from '../../agents/history.ts'
import { ROLES, Role } from '../../agents/launch.ts'
import { SCOPES, isTesting } from '../../core/scope.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { t } from '../../core/text.ts'
import { fileVersion } from '../../core/versions.ts'
import { JIRA_KEYS, type JiraKey, type JiraValues, KeyringMove, jiraLogin, moveToKeyring } from '../../settings/env.ts'
import { SaveRefusal, saveLogin } from '../../clients/jira/login.ts'
import { load as settings } from '../../settings/settings.ts'
import type { BoardChoice } from '../../clients/jira/tracker.ts'
import { STARTING_MS, agentsOf, missing, relinked, ticketOf } from './board.ts'
import { CONTEXT_MAX } from './context.ts'
import { endedOf, liveOf, pastOf, prView } from './trail.ts'
import { ticketTexts } from '../../clients/jira/ticket-text.ts'
import { actionBody, agentsPart, type Context } from '../../server/context.ts'
import { Problem, bool, conflict, flag, invalid, notFound, objectBody, ok, oneOf, route, str } from '../../server/http.ts'
import { RouteScope } from '../../server/auth.ts'
import { type Part, resource } from '../../server/module.ts'
import { type Tickets, onBoardOf, pastsMemo, type TicketNeeds } from './open.ts'
import { openedTickets, ticketsView } from './view.ts'

const log = logger('dominusd')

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

export function ticketRoutes(ctx: Context, k: Tickets, src: Omit<TicketNeeds, 'closeWriter'>): Part {
  const found = new Map<string, BoardChoice>()
  const agentsShown = agentsPart(ctx, a => [a.id, a.kind, a.title, a.state])
  const columns = () => (k.m.board ? [...k.m.board.unassigned, ...k.m.board.mine].map(x => x.column) : [])
  const pasts = pastsMemo(src.past)
  const trail = () => {
    const agents = ctx.agents()
    return { world: { live: liveOf(agents), pasts: pasts(onBoardOf(agents)), hosts: src.hosts() }, monitors: src.monitorsNow() }
  }
  const trailShown = () => {
    if (!k.m.board) return null
    const t = trail()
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
      const refused = src.reopenRefused(p)
      if (refused) throw conflict(refused.code, refused.message)
      return ctx.act(req, 'reopen ticket agent', { id: key, role, past: p.id }, async () => {
        const r = await src.reopen(p)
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
