import { type History, type Past, history, matches, pastPage, projectsOf } from '../../agents/history.ts'
import { jobRoles } from '../../agents/roles.ts'
import { join } from 'node:path'
import { CLAUDE_DIR, JOBS_DIR, STATE } from '../../core/paths.ts'
import { agentClients } from '../../agents/clients.ts'
import { t } from '../../core/text.ts'
import { pastLinks } from './past-links.ts'
import { type ReopenWorld, WHERE, Where, reopen, reopenRefusal } from './history.ts'
import { load as settings } from '../../settings/settings.ts'
import { type Context, actionBody as body } from '../../server/context.ts'
import { conflict, limitOf, none, notFound, objectBody, ok, oneOf, route } from '../../server/http.ts'
import type { PastLinkReader } from './open-session-links.ts'
import { transcriptPage } from '../../agents/turns.ts'
import { RouteScope } from '../../server/auth.ts'
import { type Part, resource } from '../../server/module.ts'

const MOST = 5000
const MOST_IDS = 50

export function openHistory(ctx: Pick<Context, 'log'>, claudeDir = CLAUDE_DIR): History {
  return history({ file: join(STATE, 'history.json'), projects: projectsOf(claudeDir), log: ctx.log, roles: jobRoles(claudeDir, JOBS_DIR) })
}

export function reopenWorld(ctx: Pick<Context, 'log'>): ReopenWorld {
  const { run, start } = agentClients(ctx.log)
  return {
    run,
    start,
    claudeDir: CLAUDE_DIR,
    log: ctx.log,
    fetchFirst: () => settings()['worktree.fetch'],
  }
}

type LinkSources = PastLinkReader & { ticketUrl: (key: string) => string }

export function historyRoutes(ctx: Context, past: History, src: LinkSources, w: ReopenWorld = reopenWorld(ctx)): Part {
  const onBoard = () => new Set(ctx.agents().map(a => a.id))
  const resources = [
    resource('/v1/history', () => [past.version(), [...onBoard()].sort().join(',')]),
    resource('/v1/history/*/links', src.version),
  ]
  const need = (id: string): Past => {
    const p = past.find(id, onBoard())
    if (p) return p
    if (ctx.agent(id)) throw conflict('on-board', t('desktop.history.onBoard'))
    throw notFound(t('desktop.history.gone'))
  }

  const routes = [
    route('GET', '/v1/history', RouteScope.Read, req => {
      const q = (req.query.get('q') ?? '').trim().toLowerCase()
      const limit = limitOf(req.query, 200, MOST)
      const ids = req.query.get('ids')
      const isWithHelpers = oneOf({ helpers: req.query.get('helpers') }, 'helpers', ['1']) === '1'
      const found = (ids === null ? past.list(onBoard()) : past.among(ids.split(',').slice(0, MOST_IDS), onBoard())).filter(p => matches(p, q))
      return ok(pastPage(found, { hasHelpers: ids !== null || isWithHelpers, limit }))
    }),

    route('GET', '/v1/history/{agentId}/transcript', RouteScope.Read, req => {
      const p = need(req.params.agentId)
      const limit = limitOf(req.query, 50, 200)
      return ok(transcriptPage(p, req.query.get('cursor'), limit))
    }),

    route('GET', '/v1/history/{agentId}/links', RouteScope.Read, req => {
      const p = need(req.params.agentId)
      return ok(pastLinks(src.of(p), src.ticketUrl))
    }),

    route('POST', '/v1/history/{agentId}/reopen', RouteScope.Spawn, async req => {
      const p = need(req.params.agentId)
      const where = oneOf(objectBody(await req.body()), 'where', WHERE) ?? Where.Same
      const refused = reopenRefusal(p, where)
      if (refused) throw conflict(refused.code, refused.message)
      return ctx.act(req, 'reopen agent', { id: p.id, where }, async () => {
        const r = await reopen(w, p, where)
        return { ...body(r), ...(r.data?.jobId ? { jobId: r.data.jobId } : {}) }
      })
    }),

    route('DELETE', '/v1/history/{agentId}', RouteScope.Act, req => {
      const p = need(req.params.agentId)
      past.hide(p.id)
      ctx.log.info('history entry removed', { id: p.id })
      return none()
    }),
  ]
  return { routes, resources }
}
