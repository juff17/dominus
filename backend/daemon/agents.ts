import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { type Agent, Need, lastSaid } from '../agents/classify.ts'
import { markStopped } from '../agents/client.ts'
import { transcriptReader } from '../agents/tail.ts'
import { heldStarts } from '../agents/holds.ts'
import { untrustedOf } from '../agents/trust.ts'
import { type TaskSpec, launch } from '../agents/launch.ts'
import { type SkillWorld, workSkill } from '../agents/work-skill.ts'
import { CoderId } from '../agents/coders/coder.ts'
import { mergeLine } from '../core/prompts/merge.ts'
import { foldersIn } from '../core/folders.ts'
import { gitSync } from '../core/git.ts'
import { CLAUDE_DIR, JOBS_DIR, JOBS_SOCKET, TABS_SOCKET, bin, claudeBin, expandHome } from '../core/paths.ts'
import { createHost } from '../agents/coders/host.ts'
import { isDir } from '../core/repos.ts'
import { type Runner, run as runProc } from '../core/proc.ts'
import { type CloseWorld, cleanSessionTree } from '../services/close-cleanup.ts'
import { sharedEngine } from '../services/proposals/kinds.ts'
import { processes } from '../core/procfs.ts'
import { t } from '../core/text.ts'
import { tmuxOf } from '../core/tmux.ts'
import { EFFORT, MODE, MODEL, type Settings } from '../settings/catalog.ts'
import { defaultFolderSetting, load as settings } from '../settings/settings.ts'
import { recents, remember, repoRoot, storePaths } from '../settings/prefs.ts'
import { type AgentServices, CloseHow, agentServices, closeQuestion, termAgent } from '../services/agents.ts'
import { go } from '../services/navigate.ts'
import { type Context, actionBody as body } from './context.ts'
import { type Route, bool, conflict, imagesOf, invalid, limitOf, none, notFound, num, objectBody, ok, oneOf, route, str, strings } from './http.ts'
import { transcriptPage } from './transcript.ts'
import { SandboxMode, Starter, sandboxMode, sandboxed } from '../agents/sandbox-policy.ts'
import { sandboxHostRefusal } from '../agents/sandbox-host.ts'
import { RouteScope } from './auth.ts'

const RUN_MS = 30_000
const bounded: Runner = (args, opts) => runProc(args, { timeout: RUN_MS, ...opts })

export function servicesOf(ctx: Context): AgentServices {
  const { tabs } = tmuxOf({ log: ctx.log, run: bounded })
  const { tabs: hostTmux } = tmuxOf({ log: ctx.log, run: bounded, socket: JOBS_SOCKET })
  const host = createHost({ dir: JOBS_DIR, tmux: hostTmux, log: ctx.log })
  return withTreeCleanup(ctx, agentServices({ run: bounded, tabs, host, spawn: (cmd, args, opts) => spawn(cmd, args, opts), claude: claudeBin(), claudeDir: CLAUDE_DIR, agents: ctx.agents, now: Date.now, log: ctx.log, processes, kill: (pid, signal) => process.kill(pid, signal), markStopped, fetchFirst: () => settings()['worktree.fetch'], sandboxHost: sockets => sandboxHostRefusal(sockets) }))
}

function withTreeCleanup(ctx: Context, svc: AgentServices): AgentServices {
  const w: CloseWorld = {
    settings,
    git: gitSync,
    agents: () => ctx.agents(),
    propose: (req, session) => sharedEngine().propose(req, { session, pane: '', tmux: '' }),
    log: ctx.log,
  }
  return {
    ...svc,
    close: async (a, place, o) => {
      const r = await svc.close(a, place, o)
      if (!r.isOk) return r
      const tree = await cleanSessionTree(a, w)
      const said = tree.kind === 'removed' ? t('hub.notes.treeRemoved', { path: tree.path }) : tree.kind === 'asked' ? t('hub.notes.treeAsked', { path: tree.path }) : ''
      return said ? { ...r, message: [r.message, said].filter(Boolean).join(' ') } : r
    },
  }
}

const trusts = (o: Record<string, unknown>): boolean => bool(o, 'trustFolder') ?? false

function need(ctx: Context, id: string): Agent {
  const a = ctx.agent(id)
  if (!a) throw notFound(t('desktop.api.agentGone'))
  return a
}

export function taskSpec(body: unknown, w?: SkillWorld): TaskSpec & { cwd: string } {
  const o = objectBody(body)
  const v = settings()
  const folder = str(o, 'folder', { required: true }) ?? ''
  const images = imagesOf(o) ?? []
  const cwd = expandHome(folder)
  if (!isDir(cwd)) throw invalid('folder', t('desktop.api.noFolder', { folder }))
  const worktree = bool(o, 'inWorktree') ?? v['newAgent.task.branch'] === 'worktree'
  const coder = oneOf(o, 'coder', [CoderId.Claude, CoderId.Antigravity] as const) ?? v['general.coder']
  const { skill, refused } = workSkill(v, { asked: str(o, 'skill', { empty: true }), coder }, w)
  if (refused) throw invalid('skill', refused)
  return {
    kind: 'task',
    cwd,
    ...(coder !== CoderId.Claude ? { coder } : {}),
    prompt: str(o, 'prompt', { required: true, empty: false }) ?? '',
    name: str(o, 'name') || undefined,
    model: oneOf(o, 'model', MODEL) ?? v['newAgent.task.model'],
    mode: oneOf(o, 'permissionMode', MODE) ?? v['newAgent.task.mode'],
    effort: oneOf(o, 'effort', EFFORT) ?? v['newAgent.task.effort'],
    sandbox: sandboxed(Starter.Task, v, bool(o, 'isSandboxed')),
    worktree,
    ...(skill ? { skill } : {}),
    ...(worktree ? { hub: [mergeLine(v['newAgent.task.merge'])] } : {}),
    ...(images.length ? { images } : {}),
  }
}

export function sessionSpec(v: Settings = settings(), w?: SkillWorld): TaskSpec & { cwd: string } {
  const folder = defaultFolderSetting(v)
  const cwd = expandHome(folder)
  if (!isDir(cwd)) throw invalid('folder', t('desktop.api.noFolder', { folder }))
  const notRepo = sandboxMode(v) === SandboxMode.Each && repoRoot(cwd) === null
  const coder = v['general.coder']
  const { skill, refused } = workSkill(v, {}, w)
  if (refused) throw invalid('skill', refused)
  return {
    kind: 'task',
    blank: true,
    cwd,
    ...(coder !== CoderId.Claude ? { coder } : {}),
    model: v['newAgent.task.model'],
    mode: v['newAgent.task.mode'],
    effort: v['newAgent.task.effort'],
    sandbox: sandboxed(Starter.Task, v) && !notRepo,
    worktree: false,
    ...(skill ? { skill } : {}),
  }
}

function terminalArgv(a: Agent, name: string): string[] | null {
  if (a.pane && a.pane.session) {
    return ['tmux', '-L', TABS_SOCKET, 'new-session', '-t', a.pane.session, '-s', name, ';', 'set', 'destroy-unattached', 'on', ';', 'set', 'status', 'off', ';', 'select-window', '-t', `${name}:${a.pane.window}`]
  }
  if (a.jobId) return [bin('dominus-attach'), a.jobId]
  return null
}

function shellArgv(a: Agent, name: string): string[] | null {
  const key = termAgent(a)
  if (!key) return null
  return [bin('dominus-term'), key, a.cwd || homedir(), name]
}

export function agentRoutes(ctx: Context, svc: AgentServices = servicesOf(ctx)): Route[] {
  const store = storePaths()
  const transcripts = transcriptReader(join(CLAUDE_DIR, 'projects'))

  return [
    route('POST', '/v1/agents', RouteScope.Spawn, async req => {
      const asked = await req.body()
      const spec = taskSpec(asked)
      const isTrusting = trusts(objectBody(asked))
      const plan = launch(spec)
      remember(store.recents, spec.cwd, ctx.agents(), homedir())
      return ctx.act(req, 'start agent', { name: plan.name, cwd: spec.cwd, ...(isTrusting ? { trusted: true } : {}) }, async () => {
        if (isTrusting) heldStarts.trustFolder(spec.cwd)
        const r = await svc.start(spec)
        if (isTrusting) await heldStarts.startRest(spec.cwd)
        return { ...body(r), name: plan.name, ...(r.data?.jobId ? { jobId: r.data.jobId } : {}) }
      })
    }),

    route('POST', '/v1/sessions', RouteScope.Spawn, req => {
      const spec = sessionSpec()
      const plan = launch(spec)
      remember(store.recents, spec.cwd, ctx.agents(), homedir())
      return ctx.act(req, 'start session', { name: plan.name, cwd: spec.cwd }, async () => {
        const r = await svc.start(spec)
        return { ...body(r), name: plan.name, ...(r.data?.jobId ? { jobId: r.data.jobId } : {}) }
      })
    }),

    route('POST', '/v1/agents/{agentId}/answer', RouteScope.Approve, async req => {
      const a = need(ctx, req.params.agentId)
      const o = objectBody(await req.body())
      const decision = oneOf(o, 'decision', ['allow', 'deny'] as const, true)
      const cmd = str(o, 'cmd', { empty: true })
      const since = num(o, 'since')
      if (a.need !== Need.Permission) throw conflict('not-waiting', t('hub.notes.answerKeys'))
      if ((cmd !== undefined && cmd !== a.cmd) || (since !== undefined && since !== a.since)) throw conflict('changed', t('desktop.api.promptChanged'))
      return ok(body(await svc.answer(a, decision === 'allow')))
    }),

    route('POST', '/v1/agents/{agentId}/go', RouteScope.Local, async req => {
      const a = need(ctx, req.params.agentId)
      const r = await go(a, { argv: terminalArgv(a, `show-${process.pid}-${Date.now().toString(36)}`), cwd: a.cwd || homedir() })
      return ok({ isOk: r.ok, message: r.message })
    }),

    route('POST', '/v1/agents/{agentId}/seen', RouteScope.Act, req => {
      svc.seen(need(ctx, req.params.agentId))
      return none()
    }),

    route('POST', '/v1/agents/{agentId}/close', RouteScope.Act, async req => {
      const a = need(ctx, req.params.agentId)
      const o = objectBody(await req.body())
      const place = str(o, 'place') ?? ''
      if (place.length > 80) throw invalid('place', 'place is at most 80 characters')
      const how = oneOf(o, 'how', [CloseHow.TabJob, CloseHow.Tab, CloseHow.Job] as const)
      const q = closeQuestion(a, place, true)
      if (q.refuse !== undefined) throw conflict('cannot-close', q.refuse)
      if (how && q.how !== how) throw conflict('changed', t('desktop.api.closeChanged'))
      const r = await svc.close(a, place, { whileBusy: true })
      if (r.code === 'cannot-close') throw conflict('cannot-close', r.message || t('desktop.api.cannotClose'))
      if (r.isOk) ctx.agentClosed(a)
      return ok(body(r))
    }),

    route('POST', '/v1/agents/{agentId}/restart', RouteScope.Spawn, async req => {
      const a = need(ctx, req.params.agentId)
      if (!a.stopped || !a.jobId) throw conflict('not-stopped', t('hub.notes.notStopped', { title: a.title }))
      return ctx.act(req, 'restart agent', { id: a.id }, async () => body(await svc.restart(a)))
    }),

    route('POST', '/v1/agents/restart-stopped', RouteScope.Spawn, async req => {
      const asked = strings(objectBody(await req.body()), 'agentIds')
      const c = svc.restartAllCheck()
      if (c.refuse !== undefined) return ok({ isOk: false, tone: 'info', message: c.refuse })
      const ids = asked ? c.ids.filter(id => asked.includes(id)) : c.ids
      return ctx.act(req, 'restart stopped', { n: ids.length }, async () => body(await svc.restartAll(ids)))
    }),

    route('GET', '/v1/agents/{agentId}/terminal', RouteScope.Local, req => {
      const a = need(ctx, req.params.agentId)
      const argv = terminalArgv(a, `desk-${process.pid}-${Date.now().toString(36)}`)
      if (!argv) throw conflict('no-terminal', t('tray.go.outside', { title: a.title }))
      return ok({ argv, cwd: a.cwd || homedir() })
    }),

    route('GET', '/v1/agents/{agentId}/shell', RouteScope.Local, req => {
      const a = need(ctx, req.params.agentId)
      const argv = shellArgv(a, `desk-shell-${process.pid}-${Date.now().toString(36)}`)
      if (!argv) throw conflict('no-terminal', t('tray.go.outside', { title: a.title }))
      return ok({ argv, cwd: a.cwd || homedir() })
    }),

    route('GET', '/v1/agents/{agentId}/transcript', RouteScope.Read, req => {
      const a = need(ctx, req.params.agentId)
      const limit = limitOf(req.query, 50, 200)
      return ok(transcriptPage(a, req.query.get('cursor'), limit))
    }),

    route('GET', '/v1/agents/{agentId}/last-message', RouteScope.Read, req => {
      const a = need(ctx, req.params.agentId)
      transcripts.keep(new Set([a.id]))
      return ok({ message: lastSaid(transcripts.read({ sessionId: a.id, cwd: a.cwd, coder: a.coder })) })
    }),

    route('GET', '/v1/folders', RouteScope.Read, req => {
      const q = (req.query.get('q') ?? '').toLowerCase()
      const limit = limitOf(req.query, 12, 200)
      const list = recents(store.recents, ctx.agents(), homedir())
      const hits = q ? list.filter(d => d.toLowerCase().includes(q)) : list
      return ok({ folders: hits.slice(0, limit).map(path => ({ path, isGitRepo: repoRoot(path) !== null, branch: null })) })
    }),

    route('GET', '/v1/folders/check', RouteScope.Read, req => {
      const path = str({ path: req.query.get('path') }, 'path', { required: true, empty: true }) ?? ''
      const dir = expandHome(path)
      const exists = path !== '' && isDir(dir)
      return ok({ path, exists, isGitRepo: exists && repoRoot(dir) !== null, untrusted: exists ? untrustedOf(dir) : null })
    }),

    route('POST', '/v1/untrusted/{repoId}/trust', RouteScope.Spawn, req =>
      ctx.act(req, 'trust repo', { id: req.params.repoId }, async () => (await heldStarts.trust(req.params.repoId)) ?? { isOk: false, message: t('agents.trust.gone') }),
    ),

    route('POST', '/v1/untrusted/{repoId}/dismiss', RouteScope.Spawn, req => {
      if (!heldStarts.dismiss(req.params.repoId)) throw notFound(t('agents.trust.gone'))
      return none()
    }),

    route('GET', '/v1/folders/inside', RouteScope.Read, req => {
      const path = str({ path: req.query.get('path') }, 'path', { required: true, empty: true }) ?? ''
      const files = oneOf({ files: req.query.get('files') }, 'files', ['any', 'exec'] as const)
      return ok({ path, ...foldersIn(expandHome(path), files) })
    }),
  ]
}
