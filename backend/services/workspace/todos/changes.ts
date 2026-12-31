import { type Item, type NewItem, add, change, fill, filerAlive, remove } from './store.ts'

type Filing = { started: number; pid: number }

export type TodoChange =
  | { change: 'add'; item: NewItem }
  | { change: 'edit'; id: string; fields: Partial<Item> }
  | { change: 'file'; id: string; fields: Partial<Item> }
  | { change: 'refile'; id: string; filing: Filing }
  | { change: 'giveUp'; id: string; pid: number; error: string }
  | { change: 'remove'; id: string }

export function changeTodo(c: TodoChange): Item | null {
  switch (c.change) {
    case 'add':
      return add(c.item) ?? null
    case 'edit':
      return change(c.id, c.fields) ?? null
    case 'file':
      return fill(c.id, c.fields) ?? null
    case 'refile':
      return change(c.id, it => (it.filing && !filerAlive(it.filing.pid) ? { filing: c.filing } : {})) ?? null
    case 'giveUp':
      return change(c.id, it => (it.filing?.pid === c.pid ? { filing: { started: it.filing.started, error: c.error } } : {})) ?? null
    case 'remove':
      return remove(c.id) ?? null
  }
}
