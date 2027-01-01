import { spawn } from 'node:child_process'
import { agentClients } from '../../../agents/clients.ts'
import { bin, expandHome } from '../../../core/paths.ts'
import { logger } from '../../../core/log.ts'
import { t } from '../../../core/text.ts'
import { chosenFolderSetting, defaultFolder, load as settings } from '../../../settings/settings.ts'
import { FilingState, type Item, STORE, add, change, filerAlive, filingState, filingTimeoutMs, handoffHere, knownRepos, load, removeIf, replaceFiling, repoOf } from './store.ts'
import { stateVersion } from '../../../core/state-file.ts'
import { changeTodo } from './changes.ts'
import { handedAgent } from './agent.ts'
import { type HandoffHow, type TodoServices, todoServices } from './work.ts'
import { type ActionResult, type Context, actionBody as body } from '../../../server/context.ts'
import { conflict, invalid, none, notFound } from '../../../server/http.ts'
import type { Body } from '../../../server/endpoint.ts'
import { TODO_API } from './api.ts'
import { CATEGORIES, ItemBy, TYPES } from './words.ts'
import { serving } from '../../../server/serve.ts'
import { type Part, resource } from '../../../server/module.ts'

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

const todoWorld = (): TodoServices => todoServices({ spawn, kill: pid => process.kill(pid), isFiler: filerAlive, settings, start: agentClients(log).start, node: process.execPath, todoCli: bin('dominus-todo') })

async function handOff(todoSvc: TodoServices, asked: readonly Item[], folder: string, how: HandoffHow): Promise<ActionResult> {
  const at = await handoffHere({ folder, ...(await repoOf(folder)) }, chosenFolderSetting(settings()))
  const started: Item[] = []
  const failed: string[] = []
  let unrecorded: unknown
  for (const { id, title } of asked) {
    const item = load().find(i => i.id === id)
    if (!item || item.done) {
      log.info('hand-off skipped', { id, why: item ? 'done' : 'gone' })
      failed.push(t('todo.handOff.settled', { title }))
      continue
    }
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
    const file = stateVersion(STORE)
    const bucket = Math.floor(Date.now() / 5000)
    if (file !== seen.file || (seen.filing && bucket !== seen.bucket)) {
      const items = load()
      const timeout = filingTimeoutMs(settings())
      seen = { file, bucket, filing: items.some(i => filingState(i, Date.now(), timeout) === FilingState.Filing), handed: items.filter(i => i.handoff).map(i => ({ handoff: i.handoff })) }
    }
    return [file, seen.filing ? bucket : 0, seen.handed.map(handedIds(ctx))]
  }
}

export function todoRoutes(ctx: Context, todoSvc: TodoServices = todoWorld()): Part {
  const resources = [
    resource('todos', todosVersion(ctx)),
  ]
  const handing = new Set<string>()
  const routes = [
    serve('GET /v1/repos', ({ answer }) => answer(200, { repos: knownRepos(load()) })),

    serve('GET /v1/todos', ({ query, answer }) => {
      const items = load().filter(i => query.done || !i.done)
      const agentOf = handedIds(ctx)
      return answer(200, { todos: items.map(i => todoView(i, Date.now(), agentOf(i))), categories: CATEGORIES.map(c => c.name), types: TYPES.map(x => x.name) })
    }),

    serve('POST /v1/todos', async ({ caller, body: b, answer }) => {
      const old = b.replaces ? load().find(x => x.id === b.replaces) : undefined
      if (old) todoSvc.stopFiler(old)
      const from = caller ? { session: caller.id, ...(caller.pane ? { pane: caller.pane.pane, paneServer: ctx.state()?.tabServer ?? '' } : {}) } : {}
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

    serve('PATCH /v1/todos/{todoId}', ({ params, body: b, answer }) => {
      need(params.todoId)
      if (b.repo && b.root === undefined) throw invalid('root', 'root is required')
      const root = expandHome(b.root ?? '')
      const item = change(params.todoId, {
        ...itemOf(b),
        ...(b.pane === undefined ? {} : { pane: b.pane, paneServer: b.paneServer ?? '' }),
        ...(b.repo ? { repo: b.repo, root, cwd: root, worktree: '', branch: '', session: '' } : {}),
      })
      if (!item) throw notFound(t('desktop.api.todoGone'))
      return answer(200, todoView(item, Date.now(), handedIds(ctx)(item)))
    }),

    serve('DELETE /v1/todos/{todoId}', ({ params, query: { ifFiling } }) => {
      const id = params.todoId
      need(id)
      const gone = removeIf(id, i => !ifFiling || !!i.filing)
      if (!gone) throw ifFiling ? conflict('filed', t('desktop.api.todoFiled')) : notFound(t('desktop.api.todoGone'))
      if (gone.filing) todoSvc.stopFiler(gone)
      return none()
    }),

    serve('GET /v1/todos/saved', ({ answer }) => answer(200, { items: load() })),

    serve('POST /v1/todos/changes', ({ body, answer }) => answer(200, { item: changeTodo(body) })),

    serve('POST /v1/todos/file', async ({ body: b, answer }) => answer(200, body(await todoSvc.file(folderOf(b.folder), b.text, b.images ?? [])))),

    serve('POST /v1/todos/{todoId}/retry', ({ params, answer }) => answer(200, body(todoSvc.retry(need(params.todoId))))),

    serve('POST /v1/todos/handoff', ({ isWaiting, body: b }) => {
      const ids = [...new Set(b.todoIds)]
      for (const id of ids) need(id)
      const busy = ids.filter(id => handing.has(id))
      if (busy.length) throw conflict('handing-off', t('desktop.api.todoHandingOff', { n: busy.length }))
      const folder = folderOf(b.folder)
      const v = settings()
      const how = { worktree: b.inWorktree ?? v['todo.handoff.branch'] === 'worktree', model: b.model ?? v['todo.handoff.model'] }
      for (const id of ids) handing.add(id)
      return ctx.act({ isWaiting }, 'hand off todos', { n: ids.length }, async () => {
        try {
          return await handOff(todoSvc, ids.map(need), folder, how)
        } finally {
          for (const id of ids) handing.delete(id)
        }
      })
    }),
  ]
  const reopened = (from: string, jobId: string): void => {
    for (const i of load()) if (from !== jobId && i.handoff?.jobId === from) change(i.id, now => (now.handoff?.jobId === from ? { handoff: { ...now.handoff, jobId } } : {}))
  }
  return { routes, resources, on: [{ 'agent reopened': ({ from, jobId }) => reopened(from, jobId) }] }
}
