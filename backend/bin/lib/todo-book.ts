import { type ApiReply, call, ensureApi } from '../../core/api.ts'
import { file } from '../../core/contract.ts'
import { rec, records, str } from '../../core/json.ts'
import { errorMessage } from '../../core/log.ts'
import { bin, stable } from '../../core/paths.ts'
import type { TodoChange } from '../../services/workspace/todos/changes.ts'
import type { Item } from '../../services/workspace/todos/store.ts'

export type TodoBook = { load: () => Promise<Item[]>; change: (c: TodoChange) => Promise<Item | null> }

export class NoAnswer extends Error {}

async function asked(method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
  if (!(await ensureApi(file('api'), undefined, stable(bin('dominusd'))))) throw new NoAnswer('Dominus isn’t answering, so the todo list can’t be read or changed. See the dominusd log')
  let r: ApiReply
  try {
    r = await call(method, path, body)
  } catch (err) {
    throw new NoAnswer(`Dominus isn’t answering: ${errorMessage(err)}`)
  }
  const said = rec(r.body)
  if (r.status < 300) return said
  throw new NoAnswer([str(said.title), str(said.detail)].filter(Boolean).join(': ') || `Dominus answered ${r.status}`)
}

export const apiBook: TodoBook = {
  load: async () => records((await asked('GET', '/v1/todos/saved')).items) as Item[],
  change: async c => {
    const { item } = await asked('POST', '/v1/todos/changes', c)
    return item ? (item as Item) : null
  },
}
