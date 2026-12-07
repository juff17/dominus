// Todos: the list across every repo, which the desktop app reads and
// changes through these routes.
// Adding, changing and removing go to the store (services/todos/store.ts),
// which locks it, as the /todo skill's dominus-todo does; filing a message by
// Claude, retrying a failed filing, stopping a filer and handing items to
// agents are services/todos/work.ts.

import { spawn } from 'node:child_process'
import { type Image, imageList } from '../core/images.ts'
import { bin, claudeBin, expandHome } from '../core/paths.ts'
import { logger } from '../core/log.ts'
import { t } from '../core/text.ts'
import { chosenFolderSetting, defaultFolder, load as settings } from '../settings/settings.ts'
import { CATEGORIES, STORE, TYPES, type Item, add, category, change, filerAlive, filingState, filingTimeoutMs, handoffHere, knownRepos, load, moveOldStoreOnce, removeIf, repoOf, replaceFiling, taskType } from '../services/todos/store.ts'
import { fileVersion } from '../core/versions.ts'
import { handedAgent } from '../services/todos/agent.ts'
import { type HandoffHow, type TodoServices, todoServices } from '../services/todos/work.ts'
import { type ActionResult, type Context, actionBody as body } from './context.ts'
import { type Route, bool, conflict, invalid, none, notFound, objectBody, ok, oneOf, route, str, strings } from './http.ts'
import { MODEL_IDS } from '../settings/models.ts'

const log = logger('todo')

// `agentId` is the agent it was handed to, as the watch sees it now
// (handedAgent), so no client works it out from pane ids of its own.
export function todoView(i: Item, now = Date.now(), agentId: string | null = null) {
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
    handoff: i.handoff ? { name: i.handoff.name, where: i.handoff.where, at: i.handoff.at, pane: i.handoff.pane || null, server: i.handoff.server ?? null, jobId: i.handoff.jobId ?? null, agentId } : null,
    images: i.images ?? [],
    // Where it was added from: the folder, and the tab and Claude session
    // when it came from one, for a client to go back to.
    origin: { cwd: i.cwd ?? null, worktree: i.worktree ?? null, pane: i.pane ?? null, paneServer: i.paneServer ?? null, session: i.session ?? null, agentId: i.agent ?? null },
  }
}

// The todo services over the real world: what runs the filer and agents.
export const todoWorld = (): TodoServices =>
  todoServices({ spawn, kill: pid => process.kill(pid), isFiler: filerAlive, settings, claude: () => claudeBin(), node: process.execPath, todoCli: bin('dominus-todo') })

// One agent after another.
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
  // null clears the type, as the contract says: an edit may send a todo's
  // fields back as they are, and most have none.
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

// By its whole id: the store's own find() takes a unique start of one,
// for the command line, and an id a client kept from an older list could
// then name another todo.
function need(id: string): Item {
  const i = load().find(x => x.id === id)
  if (!i) throw notFound(t('desktop.api.todoGone'))
  return i
}

// Where a todo goes when the caller names no folder (a client with no agent
// open to take it from): Settings' Default folder, else home, as a start
// from New agent does.
const folderOf = (given: string | undefined): string => expandHome(given?.trim() || defaultFolder(settings()))

// Each handed todo's agent id, by the watch's state now.
const handedIds = (ctx: Context) => {
  const st = ctx.state()
  return (i: Pick<Item, 'handoff'>): string | null => (i.handoff ? (handedAgent(i, st?.agents ?? [], st?.tabServer ?? '')?.id ?? null) : null)
}

// The store's version, and while a filing is open the 5 s it's in: a
// filer that dies quietly turns its filing failed by the clock, which the
// file doesn't show. The store is read again only when it changed. The
// handed todos' agents are in it too: an agent that starts, or ends, after
// the hand-off changes what the list says without the file changing.
function todosVersion(ctx: Context): () => unknown {
  let seen: { file: string; bucket: number; filing: boolean; handed: Pick<Item, 'handoff'>[] } = { file: '\0', bucket: -1, filing: false, handed: [] }
  return () => {
    const file = fileVersion(STORE)
    const bucket = Math.floor(Date.now() / 5000)
    // Read again when the file changed, and while a filing is open each 5 s,
    // so one that failed by the clock stops ticking once it has.
    if (file !== seen.file || (seen.filing && bucket !== seen.bucket)) {
      const items = load()
      // With the list's own timeout: one shorter would stop the ticks while
      // the list still says filing, and it would say so for good.
      const timeout = filingTimeoutMs(settings())
      seen = { file, bucket, filing: items.some(i => filingState(i, Date.now(), timeout) === 'filing'), handed: items.filter(i => i.handoff).map(i => ({ handoff: i.handoff })) }
    }
    return [file, seen.filing ? bucket : 0, seen.handed.map(handedIds(ctx))]
  }
}

// `todoSvc` runs the filer and agents; tests hand it fakes.
export function todoRoutes(ctx: Context, todoSvc: TodoServices = todoWorld()): Route[] {
  // The store's old home, before it moved under state, carries over.
  moveOldStoreOnce()
  // Changed here, by /todo and the filer (todo-cli.ts), or by an agent's hand-off.
  ctx.resource('/v1/todos', todosVersion(ctx))
  // The todos being handed off now.
  const handing = new Set<string>()
  return [
    route('GET', '/v1/todos', 'read', req => {
      const showDone = req.query.get('done') !== 'false'
      const items = load().filter(i => showDone || !i.done)
      const agentOf = handedIds(ctx)
      return ok({ todos: items.map(i => todoView(i, Date.now(), agentOf(i))), categories: CATEGORIES.map(c => c.name), types: TYPES.map(x => x.name) })
    }),

    // The repos a todo can be moved to (PATCH's repo and root), as
    // dominus-todo repos lists them: those todos are in, and their siblings.
    route('GET', '/v1/todos/repos', 'read', () => ok({ repos: knownRepos(load()) })),

    // One that `replaces` a failed filing takes its place, and its repo: the
    // filing's filer is stopped first, and a todo it filed meanwhile is
    // replaced too.
    route('POST', '/v1/todos', 'act', async req => {
      const o = objectBody(await req.body())
      const fields = fieldsOf(o)
      if (!fields.title) throw invalid('title', 'title is required')
      const images = Array.isArray(o.images) ? (imageList(o.images) as Image[]) : undefined
      const replaces = str(o, 'replaces')
      const old = replaces ? load().find(x => x.id === replaces) : undefined
      if (old) todoSvc.stopFiler(old)
      // One an agent adds through the MCP server keeps its session and tab,
      // so a client can go back to it, as dominus-todo add records them.
      const from = req.caller ? { session: req.caller.id, ...(req.caller.pane ? { pane: req.caller.pane.pane, paneServer: ctx.state()?.tabServer ?? '' } : {}) } : {}
      const mine = { ...fields, ...from, title: fields.title, by: 'you' as const, ...(images || replaces ? { images: images ?? [] } : {}) }
      let item = replaces ? replaceFiling(replaces, mine) : undefined
      if (!item) {
        const folder = folderOf(str(o, 'folder', { empty: true }))
        const place = await repoOf(folder)
        item = add({ ...mine, root: place.root, repo: place.repo, ...(place.worktree ? { worktree: place.worktree } : {}), ...(place.branch ? { branch: place.branch } : {}), ...(folder ? { cwd: folder } : {}) })
      }
      if (!item) throw invalid('title', t('desktop.api.todoNotSaved'))
      return ok(todoView(item), 201)
    }),

    // pane and paneServer are the tab a client reopened for it. A new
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
        const root = expandHome(str(o, 'root', { required: true }) ?? '')
        Object.assign(fields, { repo, root, cwd: root, worktree: '', branch: '', session: '' })
      }
      const item = change(req.params.todoId, fields)
      if (!item) throw notFound(t('desktop.api.todoGone'))
      return ok(todoView(item, Date.now(), handedIds(ctx)(item)))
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

    // Claude files a message as items.
    route('POST', '/v1/todos/file', 'spawn', async req => {
      const o = objectBody(await req.body())
      const text = str(o, 'text', { required: true }) ?? ''
      const folder = folderOf(str(o, 'folder', { empty: true }))
      const images = Array.isArray(o.images) ? (imageList(o.images) as Image[]) : []
      return ok(body(todoSvc.file(folder, text, images)))
    }),

    route('POST', '/v1/todos/{todoId}/retry', 'spawn', async req => {
      return ok(body(todoSvc.retry(need(req.params.todoId))))
    }),

    // A todo already being handed off (two clients at once, or a second
    // press) isn't started twice.
    route('POST', '/v1/todos/handoff', 'spawn', async req => {
      const o = objectBody(await req.body())
      // A todo named twice is handed to one agent.
      const ids = [...new Set(strings(o, 'todoIds') ?? [])]
      if (!ids.length) throw invalid('todoIds', 'todoIds must name at least one todo')
      for (const id of ids) need(id)
      const busy = ids.filter(id => handing.has(id))
      if (busy.length) throw conflict('handing-off', t('desktop.api.todoHandingOff', { n: busy.length }))
      const folder = folderOf(str(o, 'folder', { empty: true }))
      const v = settings()
      // A model claude doesn't take would fail each agent only once it ran.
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
