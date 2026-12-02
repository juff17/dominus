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
import { markReviewed } from '../agents/client.ts'
import { type TaskSpec, launch } from '../agents/launch.ts'
import { monitorsOf } from '../agents/board.ts'
import { type Image, imageList } from '../core/images.ts'
import { CONF, TABS_SOCKET, claudeBin } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { tmuxOf } from '../core/tmux.ts'
import { EFFORT, MODE, MODEL } from '../settings/catalog.ts'
import { load as settings } from '../settings/settings.ts'
import { recents, remember, storePaths } from '../settings/prefs.ts'
import { type Actions, actionsOf } from '../hub/actions.ts'
import { closeQuestion } from '../hub/board.ts'
import { P } from '../tui/term.ts'
import { go } from '../tray/navigate.ts'
import { answer } from '../tray/permission.ts'
import { startInBackground } from '../viewer/shared/background.ts'
import type { ActionResult, Context } from './context.ts'
import { type Route, bool, conflict, none, notFound, objectBody, ok, oneOf, route, str } from './http.ts'
import { transcriptPage } from './transcript.ts'


// The hub's actions, with what they'd say in its footer kept as the result.
// A green note is a success; any other colour is not.
type Said = { text: string; color: string }
function hubActions(ctx: Context): { actions: Actions; said: () => Said | null; clear: () => void } {
  let last: Said | null = null
  const servers = tmuxOf({ log: ctx.log })
  const actions = actionsOf({
    outer: servers.layout,
    tabs: servers.tabs,
    say: (text, color = P.sub) => {
      last = { text, color }
    },
    noteMs: () => 8000,
    openSession: async () => {},
    agents: ctx.agents,
    focusedFolder: () => '',
    recents: () => [],
    remember: () => {},
    win: 0,
    CONF,
    claude: claudeBin(),
    log: ctx.log,
  })
  return { actions, said: () => last, clear: () => (last = null) }
}

const resultOf = (said: Said | null, fallback: string): ActionResult =>
  said ? { isOk: said.color === P.green, message: said.text } : { isOk: false, message: fallback }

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
  const hub = hubActions(ctx)
  const store = storePaths()
  const hubRun = async (run: () => Promise<unknown> | unknown, fallback: string): Promise<ActionResult> => {
    hub.clear()
    await run()
    return resultOf(hub.said(), fallback)
  }

  return [
    route('POST', '/v1/agents', async req => {
      const spec = taskSpec(await req.body())
      const plan = launch(spec)
      remember(store.recents, spec.cwd, ctx.agents(), homedir())
      return ctx.act(req, 'start agent', { name: plan.name, cwd: spec.cwd }, async () => {
        const r = await startInBackground({ spawn, claude: claudeBin(), log: ctx.log }, plan, spec.cwd, { id: plan.name, kind: 'agent' })
        return r.err ? { isOk: false, message: t('hub.notes.bgFailed', { err: r.err }) } : { isOk: true, message: t('hub.notes.startedBg', { name: plan.name, out: r.out.trim().split('\n')[0] ?? '' }) }
      })
    }),

    route('POST', '/v1/agents/{agentId}/answer', async req => {
      const a = need(ctx, req.params.agentId)
      const decision = oneOf(objectBody(await req.body()), 'decision', ['allow', 'deny'] as const, true)
      if (a.need !== 'permission') throw conflict('not-waiting', t('hub.notes.answerKeys'))
      const r = await answer(a, decision === 'allow')
      return ok({ isOk: r.ok, message: r.message })
    }),

    route('POST', '/v1/agents/{agentId}/go', async req => {
      const r = await go(need(ctx, req.params.agentId))
      return ok({ isOk: r.ok, message: r.message })
    }),

    route('POST', '/v1/agents/{agentId}/seen', req => {
      markReviewed(need(ctx, req.params.agentId).id)
      return none()
    }),

    route('POST', '/v1/agents/{agentId}/close', async req => {
      const a = need(ctx, req.params.agentId)
      const q = closeQuestion(a, '')
      if (q.refuse !== undefined) throw conflict('cannot-close', q.refuse)
      const question = hub.actions.closeAgent(a, '')
      if (!question) throw conflict('cannot-close', hub.said()?.text ?? t('desktop.api.cannotClose'))
      return ok(await hubRun(() => question.yes(), t('desktop.api.cannotClose')))
    }),

    route('POST', '/v1/agents/{agentId}/restart', async req => {
      const a = need(ctx, req.params.agentId)
      if (!a.stopped || !a.jobId) throw conflict('not-stopped', t('hub.notes.notStopped', { title: a.title }))
      return ctx.act(req, 'restart agent', { id: a.id }, () => hubRun(() => hub.actions.restart(a), t('desktop.api.notRestarted')))
    }),

    route('POST', '/v1/agents/restart-stopped', async req => {
      hub.clear()
      const q = hub.actions.restartAll()
      if (!q) return ok(resultOf(hub.said(), t('hub.notes.noneStopped')))
      return ctx.act(req, 'restart stopped', {}, () => hubRun(() => q.yes(), t('desktop.api.notRestarted')))
    }),

    route('GET', '/v1/agents/{agentId}/terminal', req => {
      const a = need(ctx, req.params.agentId)
      const argv = terminalArgv(a, `desk-${process.pid}-${Date.now().toString(36)}`)
      if (!argv) throw conflict('no-terminal', t('tray.go.outside', { title: a.title }))
      return ok({ argv, cwd: a.cwd || homedir() })
    }),

    route('GET', '/v1/agents/{agentId}/transcript', req => {
      const a = need(ctx, req.params.agentId)
      const limit = Math.min(200, Math.max(1, Number(req.query.get('limit') ?? 50) || 50))
      return ok(transcriptPage(a, req.query.get('cursor'), limit))
    }),

    route('POST', '/v1/monitors/{monitorKey}/stop', async req => {
      const key = decodeURIComponent(req.params.monitorKey)
      const m = monitorsOf(ctx.agents()).find(x => x.key === key)
      if (!m) throw notFound(t('desktop.api.monitorGone'))
      // The API's caller has asked already: the hub's question is its own.
      hub.clear()
      const q = hub.actions.stopMonitor(m)
      if (q) await q.yes()
      return ok(resultOf(hub.said(), t('desktop.api.monitorGone')))
    }),

    route('GET', '/v1/folders', req => {
      const q = (req.query.get('q') ?? '').toLowerCase()
      const limit = Math.min(200, Math.max(1, Number(req.query.get('limit') ?? 12) || 12))
      const list = recents(store.recents, ctx.agents(), homedir())
      const hits = q ? list.filter(d => d.toLowerCase().includes(q)) : list
      return ok({ folders: hits.slice(0, limit).map(path => ({ path, isGitRepo: existsSync(join(path, '.git')), branch: null })) })
    }),
  ]
}
