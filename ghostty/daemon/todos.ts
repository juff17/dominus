// Todos: the list the viewer's Todo mode shows across every repo. Adding,
// changing and removing go straight to the store (viewer/todo/todo.ts),
// which locks it; filing a message by Claude, retrying a failed filing and
// handing items to agents run the Todo pane's own effects.

import { homedir } from 'node:os'
import { join } from 'node:path'
import { type Image, imageList } from '../core/images.ts'
import { t } from '../core/text.ts'
import { load as settings } from '../settings/settings.ts'
import { todoEffects, world as todoWorld } from '../viewer/todo/effects.ts'
import { config, createState } from '../viewer/todo/state.ts'
import { CATEGORIES, TYPES, type Item, add, category, change, filingState, filingTimeoutMs, find, load, remove, repoOf, taskType } from '../viewer/todo/todo.ts'
import type { ActionResult, Context } from './context.ts'
import { type Route, bool, invalid, none, notFound, objectBody, ok, route, str, strings } from './http.ts'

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
    handoff: i.handoff ? { name: i.handoff.name, where: i.handoff.where, at: i.handoff.at } : null,
    images: i.images ?? [],
  }
}

// The Todo pane's effects, for one folder, with what it would say kept.
async function withEffects(folder: string, ctx: Context, work: (fx: ReturnType<typeof todoEffects>, s: ReturnType<typeof createState>) => Promise<void> | void): Promise<ActionResult> {
  const s = createState(config(process.env, ['node', 'todo', folder], folder))
  let said: { text: string; tone: string } | null = null
  const fx = todoEffects(s, {
    ...todoWorld(),
    agents: () => ctx.agents(),
    say: (text, tone = 'sub') => {
      said = { text, tone }
    },
    draw: () => {},
    confirm: (_text, yes) => yes(),
    quit: () => {},
  })
  s.here = { folder, ...(await repoOf(folder)) }
  fx.readStore(true)
  await work(fx, s)
  await fx.settled()
  const n = said as { text: string; tone: string } | null
  return n ? { isOk: n.tone !== 'bad', message: n.text } : { isOk: true, message: '' }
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

export function todoRoutes(ctx: Context): Route[] {
  return [
    route('GET', '/v1/todos', req => {
      const showDone = req.query.get('done') !== 'false'
      const items = load().filter(i => showDone || !i.done)
      return ok({ todos: items.map(i => todoView(i)), categories: CATEGORIES.map(c => c.name), types: TYPES.map(x => x.name) })
    }),

    route('POST', '/v1/todos', async req => {
      const o = objectBody(await req.body())
      const fields = fieldsOf(o)
      if (!fields.title) throw invalid('title', 'title is required')
      const folder = expand(str(o, 'folder') ?? '')
      const place = folder ? await repoOf(folder) : { root: '', repo: '', worktree: '', branch: '' }
      const item = add({ ...fields, title: fields.title, root: place.root, repo: place.repo, ...(place.branch ? { branch: place.branch } : {}), ...(folder ? { cwd: folder } : {}), by: 'you' })
      if (!item) throw invalid('title', t('desktop.api.todoNotSaved'))
      return ok(todoView(item), 201)
    }),

    route('PATCH', '/v1/todos/{todoId}', async req => {
      need(req.params.todoId)
      const item = change(req.params.todoId, fieldsOf(objectBody(await req.body())))
      if (!item) throw notFound(t('desktop.api.todoGone'))
      return ok(todoView(item))
    }),

    route('DELETE', '/v1/todos/{todoId}', req => {
      need(req.params.todoId)
      remove(req.params.todoId)
      return none()
    }),

    // Claude files a message as items, as the Todo pane's "f" does.
    route('POST', '/v1/todos/file', async req => {
      const o = objectBody(await req.body())
      const text = str(o, 'text', { required: true }) ?? ''
      const folder = expand(str(o, 'folder', { required: true }) ?? '')
      const images = Array.isArray(o.images) ? (imageList(o.images) as Image[]) : []
      return ok(await withEffects(folder, ctx, fx => fx.file(text, images)))
    }),

    route('POST', '/v1/todos/{todoId}/retry', async req => {
      const item = need(req.params.todoId)
      return ok(await withEffects(item.cwd || item.root || homedir(), ctx, (fx, s) => fx.retryFiling(s.items.find(i => i.id === item.id))))
    }),

    route('POST', '/v1/todos/handoff', async req => {
      const o = objectBody(await req.body())
      const ids = strings(o, 'todoIds')
      if (!ids?.length) throw invalid('todoIds', 'todoIds must name at least one todo')
      for (const id of ids) need(id)
      const folder = expand(str(o, 'folder', { required: true }) ?? '')
      const v = settings()
      const how = { worktree: bool(o, 'inWorktree') ?? v['todo.handoff.branch'] === 'worktree', model: str(o, 'model') || v['todo.handoff.model'] }
      return ctx.act(req, 'hand off todos', { n: ids.length }, () =>
        withEffects(folder, ctx, async (fx, s) => {
          await fx.handOff(ids, s.here, how)
        }),
      )
    }),
  ]
}
