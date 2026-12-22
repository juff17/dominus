import { spawn } from 'node:child_process'
import { type History, type Past, history, matches, pastPage, projectsOf } from '../agents/history.ts'
import { jobRoles } from '../agents/roles.ts'
import { sandboxHostRefusal } from '../agents/sandbox-host.ts'
import { join } from 'node:path'
import { CLAUDE_DIR, JOBS_DIR, JOBS_SOCKET, STATE, claudeBin } from '../core/paths.ts'
import { createHost } from '../agents/coders/host.ts'
import { tmuxOf } from '../core/tmux.ts'
import { type Runner, run as runProc } from '../core/proc.ts'
import { t } from '../core/text.ts'
import type { ApprovalHistory } from '../services/approval-history.ts'
import type { HostResult } from '../services/monitors/forge.ts'
import { pastLinks } from '../services/past-links.ts'
import type { Links } from '../services/tickets/board.ts'
import { type ReopenWorld, WHERE, Where, reopen, reopenRefusal } from '../services/history.ts'
import { load as settings } from '../settings/settings.ts'
import { type Context, actionBody as body } from './context.ts'
import { type Route, conflict, limitOf, none, notFound, objectBody, ok, oneOf, route } from './http.ts'
import { transcriptPage } from './transcript.ts'
import { RouteScope } from './auth.ts'

const RUN_MS = 30_000
const MOST = 5000
const MOST_IDS = 50
const bounded: Runner = (args, opts) => runProc(args, { timeout: RUN_MS, ...opts })

export function openHistory(ctx: Pick<Context, 'log'>, claudeDir = CLAUDE_DIR): History {
  return history({ file: join(STATE, 'history.json'), projects: projectsOf(claudeDir), log: ctx.log, roles: jobRoles(claudeDir) })
}

export function reopenWorld(ctx: Pick<Context, 'log'>): ReopenWorld {
  const { tabs: hostTmux } = tmuxOf({ log: ctx.log, run: bounded, socket: JOBS_SOCKET })
  const host = process.env.DOMINUS_HOST_JOBS === '1' ? createHost({ dir: JOBS_DIR, tmux: hostTmux, log: ctx.log }) : undefined
  return {
    run: bounded,
    spawn: (cmd, args, opts) => spawn(cmd, args, opts),
    claude: claudeBin(),
    host,
    claudeDir: CLAUDE_DIR,
    log: ctx.log,
    now: Date.now,
    fetchFirst: () => settings()['worktree.fetch'],
    sandboxHost: sockets => sandboxHostRefusal(sockets),
  }
}

type LinkSources = {
  approved: Pick<ApprovalHistory, 'linkedTo' | 'version'>
  links: () => Readonly<Record<string, Links>>
  hosts: () => readonly HostResult[]
  ticketUrl: (key: string) => string
}

export function historyRoutes(ctx: Context, past: History, src: LinkSources, w: ReopenWorld = reopenWorld(ctx)): Route[] {
  const onBoard = () => new Set(ctx.agents().map(a => a.id))
  ctx.resource('/v1/history', () => [past.version(), [...onBoard()].sort().join(',')])
  ctx.resource('/v1/history/*/links', () => [src.approved.version(), src.links(), src.hosts().flatMap(h => h.prs.map(p => [p.url, p.head, p.title]))])

  const need = (id: string): Past => {
    const p = past.find(id, onBoard())
    if (p) return p
    if (ctx.agent(id)) throw conflict('on-board', t('desktop.history.onBoard'))
    throw notFound(t('desktop.history.gone'))
  }

  return [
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
      return ok(pastLinks(p, { openPrs: ctx.prsOf(p), linked: src.approved.linkedTo(p.id), links: src.links(), ticketUrl: src.ticketUrl }))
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
}
