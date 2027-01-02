import { type Changes, changes } from './effects.ts'

type Store = { loss: string; hasUnsent: () => boolean }
const stores: Store[] = []
const told = changes()

export function joinUnsent(loss: string, hasUnsent: () => boolean): Changes {
  const own = changes()
  stores.push({ loss, hasUnsent })
  return {
    ...own,
    tell: () => {
      own.tell()
      told.tell()
    },
  }
}

export const followUnsent = told.listen
export const lossesNow = (): string[] => [...new Set(stores.filter(s => s.hasUnsent()).map(s => s.loss))]

export function withoutText(losses: readonly string[], verb = 'Leave'): string {
  const last = losses.at(-1) ?? ''
  const rest = losses.slice(0, -1).join(', ')
  return `${verb} without ${rest ? `${rest} or ${last}` : last}?`
}

export function countWhileSending(loss: string): <T>(work: () => Promise<T>) => Promise<T> {
  let n = 0
  const { tell } = joinUnsent(loss, () => n > 0)
  return async work => {
    n++
    tell()
    try {
      return await work()
    } finally {
      n--
      tell()
    }
  }
}

export type Kept<V> = { get: (key: string) => V | undefined; set: (key: string, v: V) => void; delete: (key: string) => void; findLast: (is: (v: V, key: string) => boolean) => [key: string, v: V] | undefined; useChanges: () => void }

export function keptBy<V>(loss: string, isUnsent: (v: V, key: string) => boolean): Kept<V> {
  const held = new Map<string, V>()
  const { tell, useChanges } = joinUnsent(loss, () => [...held].some(([key, v]) => isUnsent(v, key)))
  return {
    get: key => held.get(key),
    set: (key, v) => {
      held.delete(key)
      held.set(key, v)
      tell()
    },
    delete: key => {
      if (held.delete(key)) tell()
    },
    findLast: is => [...held].findLast(([key, v]) => is(v, key)),
    useChanges,
  }
}
