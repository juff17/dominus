import { spawn } from 'node:child_process'
import { sandboxHostRefusal } from '../agents/sandbox-host.ts'
import { createHost } from '../agents/coders/host.ts'
import { JOBS_DIR, JOBS_SOCKET, bin, claudeBin, expandHome } from '../core/paths.ts'
import { tmuxOf } from '../core/tmux.ts'
import { logger } from '../core/log.ts'
import { t } from '../core/text.ts'
import { chosenFolderSetting, defaultFolder, load as settings } from '../settings/settings.ts'
import { CATEGORIES, FilingState, type Item, ItemBy, STORE, TYPES, add, category, change, filerAlive, filingState, filingTimeoutMs, handoffHere, knownRepos, load, moveOldStoreOnce, removeIf, replaceFiling, repoOf, taskType } from '../services/todos/store.ts'
import { fileVersion } from '../core/versions.ts'
import { handedAgent } from '../services/todos/agent.ts'
import { type HandoffHow, type TodoServices, todoServices } from '../services/todos/work.ts'
import { type ActionResult, type Context, actionBody as body } from './context.ts'
import { type Route, bool, conflict, flag, imagesOf, invalid, none, notFound, objectBody, ok, oneOf, route, str, strings } from './http.ts'
import { MODEL_IDS } from '../settings/models.ts'
import { RouteScope } from './auth.ts'

const log = logger('todo')

export function todoView(i: Item, now = Date.now(), agentId: string | null = null) {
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

export const todoWorld = (): TodoServices => {
  const { tabs: hostTmux } = tmuxOf({ log, socket: JOBS_SOCKET })
  const host = process.env.DOMINUS_HOST_JOBS === '1' ? createHost({ dir: JOBS_DIR, tmux: hostTmux, log }) : undefined
  return todoServices({ spawn, kill: pid => process.kill(pid), isFiler: filerAlive, settings, claude: () => claudeBin(), host, node: process.execPath, todoCli: bin('dominus-todo'), sandboxHost: sockets => sandboxHostRefusal(sockets) })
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

function fieldsOf(o: Record<string, unknown>): Partial<Item> {
  const out: Partial<Item> = {}
  const title = str(o, 'title')
  if (title !== undefined) {
    if (!title.trim()) throw invalid('title', 'title must not be empty')
    out.title = title.trim()
  }
  if (o.category !== undefined) {
    const c = category(o.category)
    if (!c) throw invalid('category', `category must be one of ${CATEGORIES.map(x => x.name).join(', ')}`)
    out.cat = c
  }
  if (o.type === null) out.type = null
  else if (o.type !== undefined) {
    const ty = taskType(o.type)
    if (ty === undefined) throw invalid('type', `type must be null or one of ${TYPES.map(x => x.name).join(', ')}`)
    out.type = ty
  }
  const note = str(o, 'note', { empty: true })
  if (note !== undefined) out.note = note
  const done = bool(o, 'isDone')
  if (done !== undefined) out.done = done ? Date.now() : null
  return out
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
    route('GET', '/v1/todos', RouteScope.Read, req => {
      const showDone = flag(req.query, 'done', true)
      const items = load().filter(i => showDone || !i.done)
      const agentOf = handedIds(ctx)
      return ok({ todos: items.map(i => todoView(i, Date.now(), agentOf(i))), categories: CATEGORIES.map(c => c.name), types: TYPES.map(x => x.name) })
    }),

    route('GET', '/v1/repos', RouteScope.Read, () => ok({ repos: knownRepos(load()) })),

    route('POST', '/v1/todos', RouteScope.Act, async req => {
      const o = objectBody(await req.body())
      const fields = fieldsOf(o)
      if (!fields.title) throw invalid('title', 'title is required')
      const images = imagesOf(o)
      const given = str(o, 'folder', { empty: true })
      const replaces = str(o, 'replaces')
      const old = replaces ? load().find(x => x.id === replaces) : undefined
      if (old) todoSvc.stopFiler(old)
      const from = req.caller ? { session: req.caller.id, ...(req.caller.pane ? { pane: req.caller.pane.pane, paneServer: ctx.state()?.tabServer ?? '' } : {}) } : {}
      const mine = { ...fields, ...from, title: fields.title, by: ItemBy.You, ...(images || replaces ? { images: images ?? [] } : {}) }
      let item = replaces ? replaceFiling(replaces, mine) : undefined
      if (!item) {
        const folder = folderOf(given)
        const place = await repoOf(folder)
        item = add({ ...mine, root: place.root, repo: place.repo, ...(place.worktree ? { worktree: place.worktree } : {}), ...(place.branch ? { branch: place.branch } : {}), ...(folder ? { cwd: folder } : {}) })
      }
      if (!item) throw invalid('title', t('desktop.api.todoNotSaved'))
      return ok(todoView(item), 201)
    }),

    route('PATCH', '/v1/todos/{todoId}', RouteScope.Act, async req => {
      need(req.params.todoId)
      const o = objectBody(await req.body())
      const fields = fieldsOf(o)
      const pane = str(o, 'pane')
      const paneServer = str(o, 'paneServer') ?? ''
      if (pane !== undefined) Object.assign(fields, { pane, paneServer })
      const images = imagesOf(o)
      if (images) fields.images = images
      const given = str(o, 'root')
      const repo = str(o, 'repo')
      if (repo) {
        const root = expandHome(given ?? str(o, 'root', { required: true }) ?? '')
        Object.assign(fields, { repo, root, cwd: root, worktree: '', branch: '', session: '' })
      }
      const item = change(req.params.todoId, fields)
      if (!item) throw notFound(t('desktop.api.todoGone'))
      return ok(todoView(item, Date.now(), handedIds(ctx)(item)))
    }),

    route('DELETE', '/v1/todos/{todoId}', RouteScope.Act, req => {
      const id = req.params.todoId
      need(id)
      const ifFiling = flag(req.query, 'ifFiling')
      const gone = removeIf(id, i => !ifFiling || !!i.filing)
      if (!gone) throw ifFiling ? conflict('filed', t('desktop.api.todoFiled')) : notFound(t('desktop.api.todoGone'))
      if (gone.filing) todoSvc.stopFiler(gone)
      return none()
    }),

    route('POST', '/v1/todos/file', RouteScope.Spawn, async req => {
      const o = objectBody(await req.body())
      const text = str(o, 'text', { required: true }) ?? ''
      const folder = folderOf(str(o, 'folder', { empty: true }))
      const images = imagesOf(o) ?? []
      return ok(body(todoSvc.file(folder, text, images)))
    }),

    route('POST', '/v1/todos/{todoId}/retry', RouteScope.Spawn, async req => {
      return ok(body(todoSvc.retry(need(req.params.todoId))))
    }),

    route('POST', '/v1/todos/handoff', RouteScope.Spawn, async req => {
      const o = objectBody(await req.body())
      const ids = [...new Set(strings(o, 'todoIds') ?? [])]
      if (!ids.length) throw invalid('todoIds', 'todoIds must name at least one todo')
      for (const id of ids) need(id)
      const busy = ids.filter(id => handing.has(id))
      if (busy.length) throw conflict('handing-off', t('desktop.api.todoHandingOff', { n: busy.length }))
      const folder = folderOf(str(o, 'folder', { empty: true }))
      const v = settings()
      const model = str(o, 'model') ? oneOf(o, 'model', MODEL_IDS) : undefined
      const how = { worktree: bool(o, 'inWorktree') ?? v['todo.handoff.branch'] === 'worktree', model: model ?? v['todo.handoff.model'] }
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
