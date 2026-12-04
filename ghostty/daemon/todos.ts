// Todos: the list the viewer's Todo mode shows across every repo, which the
// Todo pane and the desktop app read and change through these routes.
// Adding, changing and removing go to the store (services/todos/store.ts),
// which locks it, as the /todo skill's ghostty-todo does; filing a message by
// Claude, retrying a failed filing, stopping a filer and handing items to
// agents are services/todos/work.ts.

import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { type Image, imageList } from '../core/images.ts'
import { bin, claudeBin } from '../core/paths.ts'
import { logger } from '../core/log.ts'
import { t } from '../core/text.ts'
import { defaultFolderSetting, load as settings } from '../settings/settings.ts'
import { CATEGORIES, TYPES, type Item, add, category, change, filerAlive, filingState, filingTimeoutMs, find, handoffHere, load, moveOldStoreOnce, removeIf, repoOf, replaceFiling, taskType } from '../services/todos/store.ts'
import { type HandoffHow, type TodoServices, todoServices } from '../services/todos/work.ts'
import { type ActionResult, type Context, actionBody as body } from './context.ts'
import { type Route, bool, conflict, invalid, none, notFound, objectBody, ok, route, str, strings } from './http.ts'

const log = logger('todo')

const expand = (p: string): string => (p.startsWith('~/') ? join(homedir(), p.slice(2)) : p)

export function todoView(i: Item, now = Date.now()) {
  return {
    id: i.id,
    title: i.title,
    category: i.cat,
    type: i.type ?? null,
    note: i.note,
    by: i.by ?? 'you',
    createdAt: i.created,
    doneAt: i.done,
    root: i.root,
    repo: i.repo,
    branch: i.branch ?? null,
    filing: filingState(i, now, filingTimeoutMs(settings())) || null,
    filingError: i.filing?.error ?? null,
    filingStartedAt: i.filing?.started ?? null,
    handoff: i.handoff ? { name: i.handoff.name, where: i.handoff.where, at: i.handoff.at, pane: i.handoff.pane || null, server: i.handoff.server ?? null } : null,
    images: i.images ?? [],
    // Where it was added from: the folder, and the tab and Claude session
    // when it came from one, which the Todo pane's g goes back to.
    origin: { cwd: i.cwd ?? null, worktree: i.worktree ?? null, pane: i.pane ?? null, paneServer: i.paneServer ?? null, session: i.session ?? null, agentId: i.agent ?? null },
  }
}

// The todo services over the real world: what runs the filer and agents.
export const todoWorld = (): TodoServices =>
  todoServices({ spawn, kill: pid => process.kill(pid), isFiler: filerAlive, settings, claude: () => claudeBin(), node: process.execPath, todoCli: bin('ghostty-todo') })

// One agent after another, as the Todo pane's w does.
async function handOff(todoSvc: TodoServices, items: readonly Item[], folder: string, how: HandoffHow): Promise<ActionResult> {
  const at = await handoffHere({ folder, ...(await repoOf(folder)) }, defaultFolderSetting(settings()))
  const started: Item[] = []
  const failed: string[] = []
  let unrecorded: unknown
  for (const item of items) {
    const outcome = await todoSvc.handOffOne(item, at, how)
    if (outcome.error === undefined) {
      started.push(item)
      unrecorded ??= outcome.storeError
    } else {
      // A claude that didn't start is logged where it was run; this is the
      // hand-off as the user sees it, which a gone repo fails too.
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
  if (o.type !== undefined) {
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
  const i = find(load(), id)
  if (!i) throw notFound(t('desktop.api.todoGone'))
  return i
}

// `todoSvc` runs the filer and agents; tests hand it fakes.
export function todoRoutes(ctx: Context, todoSvc: TodoServices = todoWorld()): Route[] {
  // The store's old home, before it moved under state, carries over.
  moveOldStoreOnce()
  return [
    route('GET', '/v1/todos', 'read', req => {
      const showDone = req.query.get('done') !== 'false'
      const items = load().filter(i => showDone || !i.done)
      return ok({ todos: items.map(i => todoView(i)), categories: CATEGORIES.map(c => c.name), types: TYPES.map(x => x.name) })
    }),

    // One that `replaces` a failed filing takes its place, and its repo: the
    // filing's filer is stopped first, and a todo it filed meanwhile is
    // replaced too.
    route('POST', '/v1/todos', 'act', async req => {
      const o = objectBody(await req.body())
      const fields = fieldsOf(o)
      if (!fields.title) throw invalid('title', 'title is required')
      const images = Array.isArray(o.images) ? (imageList(o.images) as Image[]) : undefined
      const replaces = str(o, 'replaces')
      const old = replaces ? find(load(), replaces) : undefined
      if (old) todoSvc.stopFiler(old)
      const mine = { ...fields, title: fields.title, by: 'you' as const, ...(images || replaces ? { images: images ?? [] } : {}) }
      let item = replaces ? replaceFiling(replaces, mine) : undefined
      if (!item) {
        const folder = expand(str(o, 'folder') ?? '')
        const place = folder ? await repoOf(folder) : { root: '', repo: '', worktree: '', branch: '' }
        item = add({ ...mine, root: place.root, repo: place.repo, ...(place.worktree ? { worktree: place.worktree } : {}), ...(place.branch ? { branch: place.branch } : {}), ...(folder ? { cwd: folder } : {}) })
      }
      if (!item) throw invalid('title', t('desktop.api.todoNotSaved'))
      return ok(todoView(item), 201)
    }),

    // pane and paneServer are the tab the Todo pane reopened for it. A new
    // repo (its name and root, as the list of known repos has them; 'none'
    // and home for no repo) moves it to that repo's main checkout, with no
    // branch or worktree, and drops the Claude session, which can only resume
    // where it ran.
    route('PATCH', '/v1/todos/{todoId}', 'act', async req => {
      need(req.params.todoId)
      const o = objectBody(await req.body())
      const fields = fieldsOf(o)
      const pane = str(o, 'pane')
      if (pane !== undefined) Object.assign(fields, { pane, paneServer: str(o, 'paneServer') ?? '' })
      if (Array.isArray(o.images)) fields.images = imageList(o.images) as Image[]
      const repo = str(o, 'repo')
      if (repo) {
        const root = expand(str(o, 'root', { required: true }) ?? '')
        Object.assign(fields, { repo, root, cwd: root, worktree: '', branch: '', session: '' })
      }
      const item = change(req.params.todoId, fields)
      if (!item) throw notFound(t('desktop.api.todoGone'))
      return ok(todoView(item))
    }),

    // ifFiling drops it only while it's still a filing: a filer that filed it
    // meanwhile has made it a todo, which stays (409). A filing's filer is
    // stopped once the drop is written, by the pid the store has now.
    route('DELETE', '/v1/todos/{todoId}', 'act', req => {
      const id = req.params.todoId
      need(id)
      const ifFiling = req.query.get('ifFiling') === 'true'
      const gone = removeIf(id, i => !ifFiling || !!i.filing)
      if (!gone) throw ifFiling ? conflict('filed', t('desktop.api.todoFiled')) : notFound(t('desktop.api.todoGone'))
      if (gone.filing) todoSvc.stopFiler(gone)
      return none()
    }),

    // Claude files a message as items, as the Todo pane's "f" does.
    route('POST', '/v1/todos/file', 'act', async req => {
      const o = objectBody(await req.body())
      const text = str(o, 'text', { required: true }) ?? ''
      const folder = expand(str(o, 'folder', { required: true }) ?? '')
      const images = Array.isArray(o.images) ? (imageList(o.images) as Image[]) : []
      return ok(body(todoSvc.file(folder, text, images)))
    }),

    route('POST', '/v1/todos/{todoId}/retry', 'act', async req => {
      return ok(body(todoSvc.retry(need(req.params.todoId))))
    }),

    route('POST', '/v1/todos/handoff', 'act', async req => {
      const o = objectBody(await req.body())
      const ids = strings(o, 'todoIds')
      if (!ids?.length) throw invalid('todoIds', 'todoIds must name at least one todo')
      for (const id of ids) need(id)
      const folder = expand(str(o, 'folder', { required: true }) ?? '')
      const v = settings()
      const how = { worktree: bool(o, 'inWorktree') ?? v['todo.handoff.branch'] === 'worktree', model: str(o, 'model') || v['todo.handoff.model'] }
      return ctx.act(req, 'hand off todos', { n: ids.length }, () => handOff(todoSvc, ids.map(need), folder, how))
    }),
  ]
}
