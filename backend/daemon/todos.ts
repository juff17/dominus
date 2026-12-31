import { spawn } from 'node:child_process'
import { createHost } from '../agents/coders/host.ts'
import { JOBS_DIR, JOBS_SOCKET, bin, claudeBin, expandHome } from '../core/paths.ts'
import { tmuxOf } from '../core/tmux.ts'
import { logger } from '../core/log.ts'
import { t } from '../core/text.ts'
import { chosenFolderSetting, defaultFolder, load as settings } from '../settings/settings.ts'
import { FilingState, type Item, STORE, add, change, filerAlive, filingState, filingTimeoutMs, handoffHere, knownRepos, load, moveOldStoreOnce, removeIf, replaceFiling, repoOf } from '../services/todos/store.ts'
import { fileVersion } from '../core/versions.ts'
import { handedAgent } from '../services/todos/agent.ts'
import { type HandoffHow, type TodoServices, todoServices } from '../services/todos/work.ts'
import { type ActionResult, type Context, actionBody as body } from './context.ts'
import { type Route, conflict, invalid, none, notFound, ok, route } from './http.ts'
import type { Body } from '../services/endpoint.ts'
import { TODO_API } from '../services/todos/api.ts'
import { CATEGORIES, ItemBy, TYPES } from '../services/todos/words.ts'
import { serving } from './serve.ts'
import { RouteScope } from './auth.ts'

const log = logger('todo')
const serve = serving(TODO_API)

function todoView(i: Item, now = Date.now(), agentId: string | null = null) {
  return {
    id: i.id,
    title: i.title,
    category: i.cat,
    type: i.type ?? null,
    note: i.note,
    by: i.by ?? ItemBy.You,
    createdAt: i.created,
    doneAt: i.done,
    root: i.root,
    repo: i.repo,
    branch: i.branch ?? null,
    filing: filingState(i, now, filingTimeoutMs(settings())) || null,
    filingError: i.filing?.error ?? null,
    filingStartedAt: i.filing?.started ?? null,
    handoff: i.handoff ? { name: i.handoff.name, where: i.handoff.where, at: i.handoff.at, pane: i.handoff.pane || null, server: i.handoff.server ?? null, jobId: i.handoff.jobId ?? null, agentId } : null,
    images: i.images ?? [],
    origin: { cwd: i.cwd ?? null, worktree: i.worktree ?? null, pane: i.pane ?? null, paneServer: i.paneServer ?? null, session: i.session ?? null, agentId: i.agent ?? null },
  }
}

const todoWorld = (): TodoServices => {
  const { tabs: hostTmux } = tmuxOf({ log, socket: JOBS_SOCKET })
  const host = createHost({ dir: JOBS_DIR, tmux: hostTmux, log })
  return todoServices({ spawn, kill: pid => process.kill(pid), isFiler: filerAlive, settings, claude: () => claudeBin(), host, node: process.execPath, todoCli: bin('dominus-todo') })
}

async function handOff(todoSvc: TodoServices, items: readonly Item[], folder: string, how: HandoffHow): Promise<ActionResult> {
  const at = await handoffHere({ folder, ...(await repoOf(folder)) }, chosenFolderSetting(settings()))
  const started: Item[] = []
  const failed: string[] = []
  let unrecorded: unknown
  for (const item of items) {
    const outcome = await todoSvc.handOffOne(item, at, how)
    if (outcome.error === undefined) {
      started.push(item)
      unrecorded ??= outcome.storeError
    } else {
      log.warn('hand-off failed', { id: item.id, err: outcome.error })
      failed.push(`${item.title}: ${outcome.error}`)
    }
  }
  return body(todoSvc.handoffResult(started, failed, unrecorded))
}

function itemOf({ title, category: cat, type, note, isDone, images }: Partial<Body<(typeof TODO_API)['POST /v1/todos']>>): Partial<Item> {
  const given = { title, cat, type, note, images, done: isDone === undefined ? undefined : isDone ? Date.now() : null }
  return Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined))
}

function need(id: string): Item {
  const i = load().find(x => x.id === id)
  if (!i) throw notFound(t('desktop.api.todoGone'))
  return i
}

const folderOf = (given: string | undefined): string => expandHome(given?.trim() || defaultFolder(settings()))

const handedIds = (ctx: Context) => {
  const st = ctx.state()
  return (i: Pick<Item, 'handoff'>): string | null => (i.handoff ? (handedAgent(i, st?.agents ?? [], st?.tabServer ?? '')?.id ?? null) : null)
}

function todosVersion(ctx: Context): () => unknown {
  let seen: { file: string; bucket: number; filing: boolean; handed: Pick<Item, 'handoff'>[] } = { file: '\0', bucket: -1, filing: false, handed: [] }
  return () => {
    const file = fileVersion(STORE)
    const bucket = Math.floor(Date.now() / 5000)
    if (file !== seen.file || (seen.filing && bucket !== seen.bucket)) {
      const items = load()
      const timeout = filingTimeoutMs(settings())
      seen = { file, bucket, filing: items.some(i => filingState(i, Date.now(), timeout) === FilingState.Filing), handed: items.filter(i => i.handoff).map(i => ({ handoff: i.handoff })) }
    }
    return [file, seen.filing ? bucket : 0, seen.handed.map(handedIds(ctx))]
  }
}

export function todoRoutes(ctx: Context, todoSvc: TodoServices = todoWorld()): Route[] {
  moveOldStoreOnce()
  ctx.resource('/v1/todos', todosVersion(ctx))
  ctx.resource('/v1/repos', () => fileVersion(STORE))
  const handing = new Set<string>()
  return [
    serve('GET /v1/todos', ({ query, answer }) => {
      const items = load().filter(i => query.done || !i.done)
      const agentOf = handedIds(ctx)
      return answer(200, { todos: items.map(i => todoView(i, Date.now(), agentOf(i))), categories: CATEGORIES.map(c => c.name), types: TYPES.map(x => x.name) })
    }),

    route('GET', '/v1/repos', RouteScope.Read, () => ok({ repos: knownRepos(load()) })),

    serve('POST /v1/todos', async ({ req, body: b, answer }) => {
      const old = b.replaces ? load().find(x => x.id === b.replaces) : undefined
      if (old) todoSvc.stopFiler(old)
      const from = req.caller ? { session: req.caller.id, ...(req.caller.pane ? { pane: req.caller.pane.pane, paneServer: ctx.state()?.tabServer ?? '' } : {}) } : {}
      const mine = { ...(b.replaces ? { images: [] } : {}), ...itemOf(b), ...from, title: b.title, by: ItemBy.You }
      let item = b.replaces ? replaceFiling(b.replaces, mine) : undefined
      if (!item) {
        const folder = folderOf(b.folder)
        const place = await repoOf(folder)
        item = add({ ...mine, root: place.root, repo: place.repo, ...(place.worktree ? { worktree: place.worktree } : {}), ...(place.branch ? { branch: place.branch } : {}), ...(folder ? { cwd: folder } : {}) })
      }
      if (!item) throw invalid('title', t('desktop.api.todoNotSaved'))
      return answer(201, todoView(item))
    }),

    serve('PATCH /v1/todos/{todoId}', ({ req, body: b, answer }) => {
      need(req.params.todoId)
      if (b.repo && b.root === undefined) throw invalid('root', 'root is required')
      const root = expandHome(b.root ?? '')
      const item = change(req.params.todoId, {
        ...itemOf(b),
        ...(b.pane === undefined ? {} : { pane: b.pane, paneServer: b.paneServer ?? '' }),
        ...(b.repo ? { repo: b.repo, root, cwd: root, worktree: '', branch: '', session: '' } : {}),
      })
      if (!item) throw notFound(t('desktop.api.todoGone'))
      return answer(200, todoView(item, Date.now(), handedIds(ctx)(item)))
    }),

    serve('DELETE /v1/todos/{todoId}', ({ req, query: { ifFiling } }) => {
      const id = req.params.todoId
      need(id)
      const gone = removeIf(id, i => !ifFiling || !!i.filing)
      if (!gone) throw ifFiling ? conflict('filed', t('desktop.api.todoFiled')) : notFound(t('desktop.api.todoGone'))
      if (gone.filing) todoSvc.stopFiler(gone)
      return none()
    }),

    serve('POST /v1/todos/file', ({ body: b, answer }) => answer(200, body(todoSvc.file(folderOf(b.folder), b.text, b.images ?? [])))),

    serve('POST /v1/todos/{todoId}/retry', ({ req, answer }) => answer(200, body(todoSvc.retry(need(req.params.todoId))))),

    serve('POST /v1/todos/handoff', ({ req, body: b }) => {
      const ids = [...new Set(b.todoIds)]
      for (const id of ids) need(id)
      const busy = ids.filter(id => handing.has(id))
      if (busy.length) throw conflict('handing-off', t('desktop.api.todoHandingOff', { n: busy.length }))
      const folder = folderOf(b.folder)
      const v = settings()
      const how = { worktree: b.inWorktree ?? v['todo.handoff.branch'] === 'worktree', model: b.model ?? v['todo.handoff.model'] }
      for (const id of ids) handing.add(id)
      return ctx.act(req, 'hand off todos', { n: ids.length }, async () => {
        try {
          return await handOff(todoSvc, ids.map(need), folder, how)
        } finally {
          for (const id of ids) handing.delete(id)
        }
      })
    }),
  ]
}
