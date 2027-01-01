import type { Past } from '../../agents/history.ts'
import { ROLES, Role } from '../../agents/launch.ts'
import { isTesting } from '../../core/scope.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { isJustNow } from '../../core/steady.ts'
import { t } from '../../core/text.ts'
import { fileVersion } from '../../core/versions.ts'
import { JIRA_KEYS, type JiraKey, KeyringMove, jiraLogin, moveToKeyring } from '../../settings/env.ts'
import { SaveRefusal, saveLogin } from '../../clients/jira/login.ts'
import { load as settings } from '../../settings/settings.ts'
import type { BoardChoice } from '../../clients/jira/tracker.ts'
import { STARTING_MS, agentOf, agentsOf, missing, ticketOf } from './board.ts'
import { endedOf, liveOf, pastOf, prView } from './trail.ts'
import { ticketTexts } from '../../clients/jira/ticket-text.ts'
import { actionBody, type Context } from '../../server/context.ts'
import { Problem, conflict, invalid, notFound } from '../../server/http.ts'
import { serving } from '../../server/serve.ts'
import { type Part, resource } from '../../server/module.ts'
import { type Tickets, onBoardOf, pastsMemo, type TicketNeeds } from './open.ts'
import { openedTickets, ticketsView } from './view.ts'
import { TICKET_API } from './api.ts'
import { CONTEXT_MAX } from './words.ts'

const log = logger('dominusd')

const serve = serving(TICKET_API)

const FIELD_OF = { JIRA_SITE: 'site', JIRA_EMAIL: 'email', JIRA_API_TOKEN: 'token', JIRA_TOKEN_KIND: 'kind' } as const satisfies Record<JiraKey, string>

const loginView = (file: string) => {
  const v = jiraLogin({ file })
  return { ...v, fromEnv: v.fromEnv.map(key => FIELD_OF[key]) }
}

export function ticketRoutes(ctx: Context, k: Tickets, src: Omit<TicketNeeds, 'closeWriter'>): Part {
  const found = new Map<string, BoardChoice>()
  const agentsShown = () => {
    k.svc.agents()
    return Object.keys(k.m.links).map(key => [key, ROLES.map(role => agentOf(k.m, key, role)?.id ?? null), k.svc.chips(key, Role.Review)])
  }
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
    resource('board', () => k.m.fetchedAt),
    resource('tickets', () => [k.m.fetchedAt, k.m.fetch, k.m.setup, k.m.links, k.m.me?.id ?? '', agentsShown(), columns(), k.m.moving, k.m.failed, src.past.version(), trailShown(), opened()]),
    resource('jira', () => [fileVersion(k.envFile), JIRA_KEYS.map(key => !!process.env[key])]),
  ]
  const moveToken = () => {
    const r = moveToKeyring(k.envFile)
    ctx.log.info('jira token moved', { path: k.envFile, result: r })
    if (r === KeyringMove.None) throw conflict('no-token', t('desktop.api.jiraNoFileToken'))
    if (r === KeyringMove.NoKeyring) throw conflict('no-keyring', t('desktop.api.jiraNoKeyring'))
    if (r === KeyringMove.Refused) throw conflict('keyring-refused', t('desktop.api.jiraKeyringRefused'))
    ctx.publish()
  }
  const routes = [
    serve('GET /v1/jira', ({ answer }) => answer(200, loginView(k.envFile))),

    serve('PUT /v1/jira', async ({ body: { store, ...given }, answer }) => {
      const named = JIRA_KEYS.filter(key => given[FIELD_OF[key]] !== undefined)
      if (store) {
        if (named.length) throw invalid('store', 'store is sent alone')
        moveToken()
        return answer(200, { ...loginView(k.envFile), name: null })
      }
      if (!named.length) throw invalid('body', 'name at least one of site, email, token, kind')
      const saved = await saveLogin(Object.fromEntries(named.map(key => [key, given[FIELD_OF[key]]])), { file: k.envFile, environ: process.env, fetch })
      if (!saved.ok) {
        ctx.log.warn('jira login refused', { why: saved.why, keys: named, err: saved.err })
        if (saved.why === SaveRefusal.Invalid) throw invalid('body', saved.err)
        throw conflict('jira-refused', t('desktop.api.jiraRefused', { err: saved.err }))
      }
      ctx.log.info('jira login saved', { keys: named, checked: !!saved.check })
      k.svc.check().catch(err => log.warn('tickets check failed', { err: errorMessage(err) }))
      ctx.publish()
      return answer(200, { ...loginView(k.envFile), name: saved.check?.ok ? saved.check.name : null })
    }),

    serve('GET /v1/tickets', ({ answer }) => {
      if (!k.isOpened) {
        k.isOpened = true
        const first = missing(k.m.setup).length ? k.svc.check() : k.svc.refresh()
        first.catch(err => log.warn('tickets first read failed', { err: errorMessage(err) }))
      }
      return answer(200, ticketsView(k, opened(), trail()))
    }),

    serve('POST /v1/tickets/refresh', ({ query: { fresh }, isWaiting }) =>
      ctx.act({ isWaiting }, 'refresh tickets', { fresh }, async () => actionBody(await (missing(k.m.setup).length ? k.svc.check() : k.svc.refresh({ fresh })))),
    ),

    serve('GET /v1/tickets/boards', async ({ query, answer }) => {
      const r = await k.svc.boards(query.q)
      if (!r.ok) throw conflict('jira-failed', r.err || t('desktop.api.jiraFailed'))
      for (const b of r.value) found.set(b.id, b)
      return answer(200, { boards: r.value })
    }),

    serve('GET /v1/tickets/icons', async ({ query }) => {
      const icon = await k.svc.icon(query.path)
      if (!icon.ok) throw notFound(t('desktop.api.iconGone'))
      return { status: 200, bytes: icon.value.bytes, type: icon.value.type }
    }),

    serve('PUT /v1/tickets/board', ({ body: { boardId: id, name = id, project = '' }, isWaiting }) => {
      const board = found.get(id) ?? { id, name, project }
      return ctx.act({ isWaiting }, 'pick board', { id }, async () => actionBody(await k.svc.pick(board)))
    }),

    serve('POST /v1/tickets/{ticketKey}/move', ({ params: { ticketKey: key }, body: { columnId: column }, isWaiting }) => {
      if (!ticketOf(k.m.board, key)) throw notFound(t('desktop.api.ticketGone'))
      if (!k.m.board?.columns.some(c => c.id === column)) throw invalid('columnId', 'no such column on the board')
      return ctx.act({ isWaiting }, 'move ticket', { id: key, column }, async () => {
        const moving = k.svc.move(key, column)
        ctx.publish()
        return actionBody(await moving)
      })
    }),

    serve('GET /v1/tickets/{ticketKey}/details', async ({ params, answer }) => {
      const ticket = ticketOf(k.m.board, params.ticketKey)
      if (!ticket) throw notFound(t('desktop.api.ticketGone'))
      const r = await textOf(ticket.key, ticket.updated)
      const points = k.m.board?.pointsField
      return answer(200, r.ok ? { details: { ...r.value, fields: r.value.fields.filter(f => f.id !== points) }, err: null } : { details: null, err: r.err || t('desktop.api.jiraFailed') })
    }),

    serve('GET /v1/tickets/{ticketKey}/context', ({ params: { ticketKey: key }, query: { role }, answer }) => {
      if (!ticketOf(k.m.board, key)) throw notFound(t('desktop.api.ticketGone'))
      k.svc.agents()
      return answer(200, { max: CONTEXT_MAX, chips: k.svc.chips(key, role) })
    }),

    serve('POST /v1/tickets/{ticketKey}/agents/{role}/reopen', ({ params: { ticketKey: key, role: asked }, isWaiting }) => {
      const role = ROLES.find(r => r === asked)
      if (!role) throw invalid('role', 'role is work or review')
      k.svc.agents()
      if (agentsOf(k.m, key).some(a => a.role === role)) throw conflict('has-agent', t('desktop.api.ticketHasAgent', { role }))
      const link = k.m.links[key]?.[role]
      const p: Past | undefined = link && pastOf(link, src.past.list(onBoardOf(ctx.agents())))
      if (!p) throw notFound(t('desktop.history.gone'))
      const refused = src.reopenRefused(p)
      if (refused) throw conflict(refused.code, refused.message)
      return ctx.act({ isWaiting }, 'reopen ticket agent', { id: key, role, past: p.id }, async () => {
        const r = await src.reopen(p)
        const jobId = r.data?.jobId ?? ''
        if (r.isOk && jobId) k.svc.relink(key, role, jobId)
        ctx.publish()
        return { ...actionBody(r), ...(jobId ? { jobId } : {}) }
      })
    }),

    serve('POST /v1/tickets/{ticketKey}/agents', ({ params: { ticketKey: key }, body: { role, isFix, scope, context, environmentId }, isWaiting }) => {
      const ticket = ticketOf(k.m.board, key)
      if (!ticket) throw notFound(t('desktop.api.ticketGone'))
      if (role === Role.Work && isFix) throw invalid('isFix', 'isFix is for a reviewer')
      if (role === Role.Work && scope) throw invalid('scope', 'scope is for a reviewer')
      if (environmentId && role === Role.Review && !isTesting(scope ?? settings()['tickets.review.scope'])) throw invalid('environmentId', t('environments.reviewOnly'))
      if (!ctx.state()?.isListed) throw new Problem(503, 'starting', t('tray.stale.starting'))
      k.svc.agents()
      const has = agentsOf(k.m, key).find(a => a.role === role)
      if (has) throw conflict('has-agent', t('desktop.api.ticketHasAgent', { role }))
      const link = k.m.links[key]?.[role]
      if (k.svc.isStarting(key, role) || (link && isJustNow(link.at, STARTING_MS, Date.now()))) throw conflict('starting', t('desktop.api.ticketStarting', { role }))
      return ctx.act({ isWaiting }, 'start ticket agent', { id: key, role, contextChars: context.trim().length, ...(scope ? { scope } : {}), ...(environmentId ? { env: environmentId } : {}) }, async () => {
        const r = await k.svc.start(ticket, role, isFix, context, environmentId, scope)
        const name = (r.data as { name?: string } | undefined)?.name
        return { ...actionBody(r), ...(name ? { name } : {}) }
      })
    }),
  ]
  return { routes, resources, on: [{ 'agent reopened': ({ from, jobId }) => k.svc.reopened(from, jobId) }] }
}
