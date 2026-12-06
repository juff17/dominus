// The todo list through dominusd's API, for the Todo pane: the items as the
// store holds them, and adding, changing, dropping, filing, retrying and
// handing them off, each answered as a Result.

import type { Image } from '../../core/images.ts'
import { type Caller, request } from '../remote.ts'
import type { Result } from '../result.ts'
import type { Fields, Item } from './store.ts'
import type { HandoffHow } from './work.ts'

// GET /v1/todos's items, as dominusd answers them.
export type TodoView = {
  id: string
  title: string
  category: string
  type: string | null
  note: string
  by: 'you' | 'claude'
  createdAt: number
  doneAt: number | null
  root: string
  repo: string
  branch: string | null
  filing: 'filing' | 'failed' | null
  filingError: string | null
  filingStartedAt: number | null
  handoff: { name: string; where: 'tab' | 'bg'; at: number; pane: string | null; server: string | null; jobId?: string | null } | null
  images: Image[]
  origin: { cwd: string | null; worktree: string | null; pane: string | null; paneServer: string | null; session: string | null; agentId: string | null }
}

const failed = <T>(r: Result): Result<T> => r as Result<T>

// Only what's there: the store leaves a field out rather than null.
function some<T extends object>(o: T): { [K in keyof T]?: NonNullable<T[K]> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as { [K in keyof T]?: NonNullable<T[K]> }
}

// The item as the store holds it. Its filing carries dominusd's word on it,
// since the filer is dominusd's to see.
export function itemOf(v: TodoView): Item {
  const o = v.origin
  return {
    id: v.id,
    title: v.title,
    cat: v.category,
    type: v.type,
    note: v.note,
    by: v.by,
    created: v.createdAt,
    done: v.doneAt,
    root: v.root,
    repo: v.repo,
    ...some({ branch: v.branch, cwd: o.cwd, worktree: o.worktree, pane: o.pane, paneServer: o.paneServer, session: o.session, agent: o.agentId }),
    ...(v.handoff ? { handoff: { name: v.handoff.name, where: v.handoff.where, at: v.handoff.at, pane: v.handoff.pane ?? '', ...some({ server: v.handoff.server, jobId: v.handoff.jobId }) } } : {}),
    ...(v.filing ? { filing: { started: v.filingStartedAt ?? 0, state: v.filing, ...some({ error: v.filingError }) } } : {}),
    ...(v.images.length ? { images: v.images } : {}),
  }
}

export async function todosOverApi(c: Caller): Promise<Result<Item[]>> {
  const r = await request<{ todos: TodoView[] }>(c, 'GET', '/v1/todos')
  return r.isOk && r.data ? { ...r, data: r.data.todos.map(itemOf) } : failed(r)
}

async function oneItem(r: Promise<Result<TodoView>>): Promise<Result<Item>> {
  const done = await r
  return done.isOk && done.data ? { ...done, data: itemOf(done.data) } : failed(done)
}

export type NewTodo = Pick<Item, 'title' | 'cat' | 'note'> & { folder: string; images?: readonly Image[]; replaces?: string }

export const addOverApi = (c: Caller, n: NewTodo): Promise<Result<Item>> =>
  oneItem(
    request<TodoView>(c, 'POST', '/v1/todos', {
      title: n.title,
      category: n.cat,
      note: n.note,
      folder: n.folder,
      ...(n.images ? { images: n.images } : {}),
      ...(n.replaces ? { replaces: n.replaces } : {}),
    }),
  )

// The store's fields as PATCH takes them. A repo moves it there, at its root.
function changeBody(f: Fields): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (f.title !== undefined) body.title = f.title
  if (f.cat !== undefined) body.category = f.cat
  if (f.type !== undefined) body.type = f.type
  if (f.note !== undefined) body.note = f.note
  if (f.done !== undefined) body.isDone = f.done !== null
  if (f.images !== undefined) body.images = f.images
  if (f.repo !== undefined) Object.assign(body, { repo: f.repo, root: f.root ?? '' })
  if (f.pane !== undefined) Object.assign(body, { pane: f.pane, paneServer: f.paneServer ?? '' })
  return body
}

// data is undefined for one that's gone.
export async function changeOverApi(c: Caller, id: string, f: Fields): Promise<Result<Item | undefined>> {
  const r = await oneItem(request<TodoView>(c, 'PATCH', `/v1/todos/${encodeURIComponent(id)}`, changeBody(f)))
  return r.isOk || r.code !== 'not-found' ? r : { ...r, isOk: true, tone: 'ok', message: '', data: undefined }
}

// ifFiling drops it only while it's still a filing; a filing's filer is
// stopped. data says whether it went.
export async function deleteOverApi(c: Caller, id: string, ifFiling: boolean): Promise<Result<boolean>> {
  const r = await request(c, 'DELETE', `/v1/todos/${encodeURIComponent(id)}${ifFiling ? '?ifFiling=true' : ''}`)
  if (r.isOk) return { ...r, data: true }
  return r.code === 'filed' || r.code === 'not-found' ? { ...r, isOk: true, tone: 'ok', message: '', data: false } : failed(r)
}

export const fileOverApi = (c: Caller, folder: string, text: string, images: readonly Image[] = []): Promise<Result> =>
  request(c, 'POST', '/v1/todos/file', { folder, text, ...(images.length ? { images } : {}) })

export const retryOverApi = (c: Caller, id: string): Promise<Result> => request(c, 'POST', `/v1/todos/${encodeURIComponent(id)}/retry`)

export const handOffOverApi = (c: Caller, ids: readonly string[], folder: string, how: HandoffHow): Promise<Result> =>
  request(c, 'POST', '/v1/todos/handoff?wait=true', { todoIds: ids, folder, inWorktree: how.worktree, model: how.model })
