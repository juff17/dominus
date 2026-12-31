import { type History, type Past, history, matches, pastPage, projectsOf } from '../../agents/history.ts'
import { jobRoles } from '../../agents/roles.ts'
import { join } from 'node:path'
import { CLAUDE_DIR, JOBS_DIR, STATE } from '../../core/paths.ts'
import { agentClients } from '../../agents/clients.ts'
import { t } from '../../core/text.ts'
import { pastLinks } from './past-links.ts'
import { type ReopenWorld, reopen, reopenRefusal } from './history.ts'
import { load as settings } from '../../settings/settings.ts'
import { type Context, actionBody as body } from '../../server/context.ts'
import { conflict, none, notFound } from '../../server/http.ts'
import { serving } from '../../server/serve.ts'
import type { PastLinkReader } from './open-session-links.ts'
import { HISTORY_API } from './history-api.ts'
import { type Part, resource } from '../../server/module.ts'

const MOST_IDS = 50
const serve = serving(HISTORY_API)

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
    resource('history', () => [past.version(), [...onBoard()].sort().join(',')]),
    resource('past links', src.version),
  ]
  const need = (id: string): Past => {
    const p = past.find(id, onBoard())
    if (p) return p
    if (ctx.agent(id)) throw conflict('on-board', t('desktop.history.onBoard'))
    throw notFound(t('desktop.history.gone'))
  }

  const routes = [
    serve('GET /v1/history', ({ query: { q = '', limit, ids, helpers }, answer }) => {
      const found = (ids === undefined ? past.list(onBoard()) : past.among(ids.split(',').slice(0, MOST_IDS), onBoard())).filter(p => matches(p, q.trim().toLowerCase()))
      return answer(200, pastPage(found, { hasHelpers: ids !== undefined || helpers === '1', limit }))
    }),

    serve('GET /v1/history/{agentId}/links', async ({ params, answer }) => answer(200, pastLinks(await src.of(need(params.agentId)), src.ticketUrl))),

    serve('POST /v1/history/{agentId}/reopen', ({ params, body: { where }, isWaiting }) => {
      const p = need(params.agentId)
      const refused = reopenRefusal(p, where)
      if (refused) throw conflict(refused.code, refused.message)
      return ctx.act({ isWaiting }, 'reopen agent', { id: p.id, where }, async () => {
        const r = await reopen(w, p, where)
        return { ...body(r), ...(r.data?.jobId ? { jobId: r.data.jobId } : {}) }
      })
    }),

    serve('DELETE /v1/history/{agentId}', ({ params }) => {
      const p = need(params.agentId)
      past.hide(p.id)
      ctx.log.info('history entry removed', { id: p.id })
      return none()
    }),
  ]
  return { routes, resources }
}
