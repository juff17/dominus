// The agents part of the API: start one (a task, or a ticket's worker,
// reviewer or tester), answer its permission prompt, go to it in Ghostty,
// mark it seen, close, restart, stop its monitors, and what a terminal runs
// to show it live. Each runs the code the hub's keys and the tray's buttons
// run, so the three clients do the same thing.

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '../agents/classify.ts'
import { markStopped } from '../agents/client.ts'
import { type TaskSpec, launch } from '../agents/launch.ts'
import { monitorsOf } from '../agents/board.ts'
import { type Image, imageList } from '../core/images.ts'
import { CLAUDE_DIR, CONF, TABS_SOCKET, claudeBin } from '../core/paths.ts'
import { run as runProc } from '../core/proc.ts'
import { processes } from '../core/procfs.ts'
import { t } from '../core/text.ts'
import { tmuxOf } from '../core/tmux.ts'
import { EFFORT, MODE, MODEL } from '../settings/catalog.ts'
import { load as settings } from '../settings/settings.ts'
import { recents, remember, storePaths } from '../settings/prefs.ts'
import { type AgentServices, agentServices, closeQuestion } from '../services/agents.ts'
import { go, showHub } from '../services/navigate.ts'
import { type Context, actionBody as body } from './context.ts'
import { type Route, bool, conflict, none, notFound, objectBody, ok, oneOf, route, str, strings } from './http.ts'
import { transcriptPage } from './transcript.ts'


// The agent services (services/agents.ts) over dominusd's world. A result
// says what the hub's footer would; the API's body carries it as is.
function servicesOf(ctx: Context): AgentServices {
  const { tabs } = tmuxOf({ log: ctx.log })
  return agentServices({ run: runProc, tabs, spawn: (cmd, args, opts) => spawn(cmd, args, opts), claude: claudeBin(), CONF, claudeDir: CLAUDE_DIR, agents: ctx.agents, now: Date.now, log: ctx.log, processes, kill: (pid, signal) => process.kill(pid, signal), markStopped })
}


function need(ctx: Context, id: string): Agent {
  const a = ctx.agent(id)
  if (!a) throw notFound(t('desktop.api.agentGone'))
  return a
}

// A new agent's spec from the request, with New agent's defaults for
// what it leaves out (Settings › New agent).
export function taskSpec(body: unknown): TaskSpec & { cwd: string } {
  const o = objectBody(body)
  const v = settings()
  const folder = str(o, 'folder', { required: true }) ?? ''
  const images = Array.isArray(o.images) ? imageList(o.images) : []
  return {
    kind: 'task',
    cwd: folder.startsWith('~/') ? join(homedir(), folder.slice(2)) : folder,
    prompt: str(o, 'prompt', { required: true, empty: false }) ?? '',
    name: str(o, 'name') || undefined,
    model: oneOf(o, 'model', MODEL) ?? v['newAgent.task.model'],
    mode: oneOf(o, 'permissionMode', MODE) ?? v['newAgent.task.mode'],
    effort: oneOf(o, 'effort', EFFORT) ?? v['newAgent.task.effort'],
    chrome: bool(o, 'hasChrome') ?? v['newAgent.task.chrome'] === 'on',
    sandbox: bool(o, 'isSandboxed') ?? v['newAgent.task.sandbox'],
    worktree: bool(o, 'inWorktree') ?? v['newAgent.task.branch'] === 'worktree',
    ...(images.length ? { images: images as Image[] } : {}),
  }
}

// What a terminal runs to show the agent live: a background job's
// `claude attach`, or a session grouped with its tab's, so the tab the
// workspace shows doesn't change under it.
export function terminalArgv(a: Agent, name: string): string[] | null {
  if (a.pane && a.pane.session) {
    return ['tmux', '-L', TABS_SOCKET, '-f', join(CONF, 'tmux.conf'), 'new-session', '-t', a.pane.session, '-s', name, ';', 'set', 'destroy-unattached', 'on', ';', 'select-window', '-t', `${name}:${a.pane.window}`]
  }
  if (a.jobId) return [join(CONF, 'bin', 'ghostty-hub'), 'attach', a.jobId]
  return null
}

export function agentRoutes(ctx: Context): Route[] {
  const svc = servicesOf(ctx)
  const store = storePaths()

  return [
    route('POST', '/v1/agents', 'act', async req => {
      const spec = taskSpec(await req.body())
      const plan = launch(spec)
      remember(store.recents, spec.cwd, ctx.agents(), homedir())
      return ctx.act(req, 'start agent', { name: plan.name, cwd: spec.cwd }, async () => body(await svc.start(spec)))
    }),

    route('POST', '/v1/agents/{agentId}/answer', 'approve', async req => {
      const a = need(ctx, req.params.agentId)
      const decision = oneOf(objectBody(await req.body()), 'decision', ['allow', 'deny'] as const, true)
      if (a.need !== 'permission') throw conflict('not-waiting', t('hub.notes.answerKeys'))
      return ok(body(await svc.answer(a, decision === 'allow')))
    }),

    route('POST', '/v1/agents/{agentId}/go', 'local', async req => {
      const r = await go(need(ctx, req.params.agentId))
      return ok({ isOk: r.ok, message: r.message })
    }),

    // The tray's hub button: the hub's window in the newest Ghostty window.
    route('POST', '/v1/layout/hub', 'local', async () => {
      const r = await showHub()
      return ok({ isOk: r.ok, message: r.message, shouldRaise: Boolean(r.raise), ...(r.layout ? { layout: r.layout } : {}) })
    }),

    route('POST', '/v1/agents/{agentId}/seen', 'act', req => {
      svc.seen(need(ctx, req.params.agentId))
      return none()
    }),

    route('POST', '/v1/agents/{agentId}/close', 'act', async req => {
      const a = need(ctx, req.params.agentId)
      const place = (str(objectBody(await req.body()), 'place') ?? '').slice(0, 80)
      const q = closeQuestion(a, place)
      if (q.refuse !== undefined) throw conflict('cannot-close', q.refuse)
      const r = await svc.close(a, place)
      if (r.code === 'cannot-close') throw conflict('cannot-close', r.message || t('desktop.api.cannotClose'))
      return ok(body(r))
    }),

    route('POST', '/v1/agents/{agentId}/restart', 'act', async req => {
      const a = need(ctx, req.params.agentId)
      if (!a.stopped || !a.jobId) throw conflict('not-stopped', t('hub.notes.notStopped', { title: a.title }))
      return ctx.act(req, 'restart agent', { id: a.id }, async () => body(await svc.restart(a)))
    }),

    route('POST', '/v1/agents/restart-stopped', 'act', async req => {
      const c = svc.restartAllCheck()
      if (c.refuse !== undefined) return ok({ isOk: false, tone: 'info', message: c.refuse })
      const asked = strings(objectBody(await req.body()), 'agentIds')
      const ids = asked ? c.ids.filter(id => asked.includes(id)) : c.ids
      return ctx.act(req, 'restart stopped', { n: ids.length }, async () => body(await svc.restartAll(ids)))
    }),

    route('GET', '/v1/agents/{agentId}/terminal', 'local', req => {
      const a = need(ctx, req.params.agentId)
      const argv = terminalArgv(a, `desk-${process.pid}-${Date.now().toString(36)}`)
      if (!argv) throw conflict('no-terminal', t('tray.go.outside', { title: a.title }))
      return ok({ argv, cwd: a.cwd || homedir() })
    }),

    route('GET', '/v1/agents/{agentId}/transcript', 'read', req => {
      const a = need(ctx, req.params.agentId)
      const limit = Math.min(200, Math.max(1, Number(req.query.get('limit') ?? 50) || 50))
      return ok(transcriptPage(a, req.query.get('cursor'), limit))
    }),

    route('POST', '/v1/monitors/{monitorKey}/stop', 'act', async req => {
      const key = decodeURIComponent(req.params.monitorKey)
      const m = monitorsOf(ctx.agents()).find(x => x.key === key)
      if (!m) throw notFound(t('desktop.api.monitorGone'))
      // The API's caller has asked already: the question is its own.
      const c = svc.stopMonitorCheck(m)
      if (c.refuse !== undefined) return ok({ isOk: false, tone: 'info', message: c.refuse })
      return ok(body(await svc.stopMonitor(m)))
    }),

    route('GET', '/v1/folders', 'read', req => {
      const q = (req.query.get('q') ?? '').toLowerCase()
      const limit = Math.min(200, Math.max(1, Number(req.query.get('limit') ?? 12) || 12))
      const list = recents(store.recents, ctx.agents(), homedir())
      const hits = q ? list.filter(d => d.toLowerCase().includes(q)) : list
      return ok({ folders: hits.slice(0, limit).map(path => ({ path, isGitRepo: existsSync(join(path, '.git')), branch: null })) })
    }),
  ]
}
