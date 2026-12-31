const LIST_KEYS = { agents: 'id', families: 'key', proposals: 'id', handed: 'id', scheduled: 'id', notes: 'file', untrusted: 'id' } as const
type ListName = keyof typeof LIST_KEYS
const LISTS = Object.keys(LIST_KEYS) as ListName[]

export type State = Record<string, unknown> & { [K in ListName]?: readonly object[] }
type ListChange = { all: readonly object[] } | { set?: readonly object[]; gone?: readonly string[]; order?: readonly string[]; n: number }
export type StateChange = { lists: { [K in ListName]?: ListChange }; rest: Record<string, unknown> }
export type Stamp = { run: string; seq: number }
export type ChangeMessage = Stamp & StateChange & { reads: readonly string[] }

export type Cut = { lists: Record<ListName, Map<string, string>>; items: Record<ListName, readonly object[]>; rest: Record<string, string>; values: Record<string, unknown>; isUnique: Record<ListName, boolean> }

const idOf = (list: ListName, item: object): string => String((item as Record<string, unknown>)[LIST_KEYS[list]])
const fromLists = <V>(make: (l: ListName) => V): Record<ListName, V> => Object.fromEntries(LISTS.map(l => [l, make(l)])) as Record<ListName, V>
const isList = (k: string): k is ListName => Object.hasOwn(LIST_KEYS, k)

type EveryKey<S> = { [K in keyof S]-?: Exclude<S[K], undefined> }

export function cut<S extends State>(state: S & EveryKey<S>): Cut {
  const items = fromLists(l => state[l] ?? [])
  const lists = fromLists(l => new Map(items[l].map(x => [idOf(l, x), JSON.stringify(x)])))
  const values = Object.fromEntries(Object.entries(state).filter(([k, v]) => !isList(k) && v !== undefined))
  return { lists, items, values, rest: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, JSON.stringify(v)])), isUnique: fromLists(l => lists[l].size === items[l].length) }
}

const isSame = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])

function placed(was: readonly string[], set: readonly string[], gone: ReadonlySet<string>): string[] {
  const had = new Set(was)
  return [...was.filter(id => !gone.has(id)), ...set.filter(id => !had.has(id))]
}

function listChange(was: Cut, now: Cut, l: ListName): ListChange | null {
  if (!was.isUnique[l] || !now.isUnique[l]) return isSame(was.items[l].map(x => JSON.stringify(x)), now.items[l].map(x => JSON.stringify(x))) ? null : { all: now.items[l] }
  const [before, after] = [was.lists[l], now.lists[l]]
  const set = now.items[l].filter(x => before.get(idOf(l, x)) !== after.get(idOf(l, x)))
  const gone = [...before.keys()].filter(id => !after.has(id))
  const order = [...after.keys()]
  const isMoved = !isSame(placed([...before.keys()], set.map(x => idOf(l, x)), new Set(gone)), order)
  if (!set.length && !gone.length && !isMoved) return null
  return { ...(set.length ? { set } : {}), ...(gone.length ? { gone } : {}), ...(isMoved ? { order } : {}), n: order.length }
}

export function changeBetween(was: Cut, now: Cut): StateChange | null {
  const lists: StateChange['lists'] = {}
  for (const l of LISTS) {
    const change = listChange(was, now, l)
    if (change) lists[l] = change
  }
  const rest = Object.fromEntries(Object.entries(now.values).filter(([k]) => was.rest[k] !== now.rest[k]))
  return Object.keys(lists).length || Object.keys(rest).length ? { lists, rest } : null
}

function listAfter(l: ListName, was: readonly object[], c: ListChange): readonly object[] | null {
  if ('all' in c) return c.all
  const byId = new Map(was.map(x => [idOf(l, x), x]))
  const set = (c.set ?? []).map(x => [idOf(l, x), x] as const)
  const gone = new Set(c.gone)
  if ([...gone].some(id => !byId.has(id))) return null
  const order = c.order ?? placed([...byId.keys()], set.map(([id]) => id), gone)
  for (const [id, x] of set) byId.set(id, x)
  const items = order.flatMap(id => byId.get(id) ?? [])
  return items.length === c.n && order.length === c.n ? items : null
}

export function applied<S extends State>(state: S, change: StateChange): S | null {
  if (!Object.keys(change.lists).length && !Object.keys(change.rest).length) return state
  const next: Record<string, unknown> = { ...state, ...change.rest }
  for (const [name, c] of Object.entries(change.lists)) {
    if (!isList(name)) return null
    const items = listAfter(name, state[name] ?? [], c)
    if (!items) return null
    next[name] = items
  }
  return next as S
}

export function covers(read: string, path: string): boolean {
  const [r, p] = [read.split('/'), path.split('?')[0].split('/')]
  return r.length === p.length && r.every((part, i) => part === p[i] || part.startsWith('{'))
}
