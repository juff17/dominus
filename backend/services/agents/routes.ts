import { homedir } from 'node:os'
import type { Agent, Last } from '../../agents/classify.ts'
import { heldStarts } from '../../agents/holds.ts'
import { untrustedOf } from '../../agents/trust.ts'
import { launch } from '../../agents/launch.ts'
import { foldersIn } from '../../core/folders.ts'
import { TABS_SOCKET, bin, expandHome } from '../../core/paths.ts'
import { isDir } from '../../core/repos.ts'
import { t } from '../../core/text.ts'
import { recents, remember, repoRoot, storePaths } from '../../settings/prefs.ts'
import { type AgentServices, closeQuestion, termAgent } from '../../agents/control.ts'
import { go } from './navigate.ts'
import { type Context, actionBody as body } from '../../server/context.ts'
import { conflict, none, notFound } from '../../server/http.ts'
import { serving } from '../../server/serve.ts'
import { transcriptPage } from '../../agents/turns.ts'
import type { History } from '../../agents/history.ts'
import { fileVersion } from '../../core/versions.ts'
import { type Part, resource } from '../../server/module.ts'
import { AGENT_API } from './api.ts'
import { sessionSpec, taskSpec } from './new-agent.ts'

const serve = serving(AGENT_API)

function need(ctx: Context, id: string): Agent {
  const a = ctx.agent(id)
  if (!a) throw notFound(t('desktop.api.agentGone'))
  return a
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

export function agentRoutes(ctx: Context, svc: AgentServices, past: Pick<History, 'find'>, lastSaid: (a: Agent) => Last | null): Part {
  const store = storePaths()

  const routes = [
    serve('POST /v1/agents', ({ body: asked, isWaiting }) => {
      const spec = asked.isBlank ? sessionSpec() : taskSpec(asked)
      const isTrusting = !asked.isBlank && asked.trustFolder === true
      const plan = launch(spec)
      remember(store.recents, spec.cwd, ctx.agents(), homedir())
      return ctx.act({ isWaiting }, asked.isBlank ? 'start session' : 'start agent', { name: plan.name, cwd: spec.cwd, ...(isTrusting ? { trusted: true } : {}) }, async () => {
        if (isTrusting) heldStarts.trustFolder(spec.cwd)
        const r = await svc.start(spec)
        if (isTrusting) await heldStarts.startRest(spec.cwd)
        return { ...body(r), name: plan.name, ...(r.data?.jobId ? { jobId: r.data.jobId } : {}) }
      })
    }),

    serve('POST /v1/agents/{agentId}/go', async ({ params, answer }) => {
      const a = need(ctx, params.agentId)
      const r = await go(a, { argv: terminalArgv(a, `show-${process.pid}-${Date.now().toString(36)}`), cwd: a.cwd || homedir() })
      return answer(200, { isOk: r.ok, message: r.message })
    }),

    serve('POST /v1/agents/{agentId}/close', async ({ params, body: { place = '', how }, answer }) => {
      const a = need(ctx, params.agentId)
      const q = closeQuestion(a, place, true)
      if (q.refuse !== undefined) throw conflict('cannot-close', q.refuse)
      if (how && q.how !== how) throw conflict('changed', t('desktop.api.closeChanged'))
      const r = await svc.close(a, place, { whileBusy: true, isAsked: true })
      if (r.code === 'cannot-close') throw conflict('cannot-close', r.message || t('desktop.api.cannotClose'))
      if (r.isOk) ctx.tell('agent closed', a)
      return answer(200, body(r))
    }),

    serve('POST /v1/agents/{agentId}/restart', ({ params, isWaiting }) => {
      const a = need(ctx, params.agentId)
      if (!a.stopped || !a.jobId) throw conflict('not-stopped', t('hub.notes.notStopped', { title: a.title }))
      return ctx.act({ isWaiting }, 'restart agent', { id: a.id }, async () => body(await svc.restart(a)))
    }),

    serve('POST /v1/agents/restart-stopped', ({ body: { agentIds: asked }, isWaiting, answer }) => {
      const c = svc.restartAllCheck()
      if (c.refuse !== undefined) return answer(200, { isOk: false, tone: 'info', message: c.refuse })
      const ids = asked ? c.ids.filter(id => asked.includes(id)) : c.ids
      return ctx.act({ isWaiting }, 'restart stopped', { n: ids.length }, async () => body(await svc.restartAll(ids)))
    }),

    serve('GET /v1/agents/{agentId}/terminal', ({ params, query: { kind }, answer }) => {
      const a = need(ctx, params.agentId)
      const own = `${process.pid}-${Date.now().toString(36)}`
      const argv = kind === 'shell' ? shellArgv(a, `desk-shell-${own}`) : terminalArgv(a, `desk-${own}`)
      if (!argv) throw conflict('no-terminal', t('tray.go.outside', { title: a.title }))
      return answer(200, { argv, cwd: a.cwd || homedir() })
    }),

    serve('GET /v1/agents/{agentId}/transcript', async ({ params: { agentId }, query: { cursor = null, limit }, answer }) => {
      const found = ctx.agent(agentId) ?? past.find(agentId, new Set(ctx.agents().map(a => a.id)))
      if (!found) throw notFound(t('desktop.api.agentGone'))
      return answer(200, await transcriptPage(found, cursor, limit))
    }),

    serve('GET /v1/agents/{agentId}/last-message', ({ params, answer }) => answer(200, { message: lastSaid(need(ctx, params.agentId)) })),

    serve('GET /v1/folders', ({ query: { q = '', limit }, answer }) => {
      const list = recents(store.recents, ctx.agents(), homedir())
      const hits = q ? list.filter(d => d.toLowerCase().includes(q.toLowerCase())) : list
      return answer(200, { folders: hits.slice(0, limit).map(path => ({ path, isGitRepo: repoRoot(path) !== null, branch: null })) })
    }),

    serve('GET /v1/folders/check', ({ query: { path }, answer }) => {
      const dir = expandHome(path)
      const exists = path !== '' && isDir(dir)
      return answer(200, { path, exists, isGitRepo: exists && repoRoot(dir) !== null, untrusted: exists ? untrustedOf(dir) : null })
    }),

    serve('GET /v1/folders/inside', ({ query: { path, files }, answer }) => answer(200, { path, ...foldersIn(expandHome(path), files) })),

    serve('POST /v1/untrusted/{repoId}/trust', ({ params: { repoId }, isWaiting }) =>
      ctx.act({ isWaiting }, 'trust repo', { id: repoId }, async () => (await heldStarts.trust(repoId)) ?? { isOk: false, message: t('agents.trust.gone') }),
    ),

    serve('DELETE /v1/untrusted/{repoId}', ({ params: { repoId } }) => {
      if (!heldStarts.dismiss(repoId)) throw notFound(t('agents.trust.gone'))
      return none()
    }),
  ]
  return { routes, resources: [resource('recent folders', () => fileVersion(store.recents))] }
}
