import { changes } from '../effects.ts'
import type { Role } from './ticket-model.ts'

const LISTED_WITHIN_MS = 30_000

export const Doing = { Start: 'Starting…', Reopen: 'Reopening…' } as const
export type Doing = (typeof Doing)[keyof typeof Doing]

export function ticketStarts(listedWithinMs: number = LISTED_WITHIN_MS) {
  const going = new Map<string, { doing: Doing }>()
  const { tell, useChanges } = changes()
  const idOf = (key: string, role: Role): string => `${key}:${role}`
  const doing = (key: string, role: Role): Doing | undefined => going.get(idOf(key, role))?.doing
  const drop = (id: string): void => {
    if (going.delete(id)) tell()
  }
  return {
    doing,
    useDoing: (key: string, role: Role): Doing | undefined => {
      useChanges()
      return doing(key, role)
    },
    listed: (key: string, role: Role): void => drop(idOf(key, role)),
    async run(key: string, role: Role, what: Doing, send: () => Promise<boolean>): Promise<void> {
      const id = idOf(key, role)
      if (going.has(id)) return
      const mine = { doing: what }
      going.set(id, mine)
      tell()
      const dropMine = () => {
        if (going.get(id) === mine) drop(id)
      }
      let isStarted = false
      try {
        isStarted = await send()
      } finally {
        if (isStarted) setTimeout(dropMine, listedWithinMs)
        else dropMine()
      }
    },
  }
}

export const starts = ticketStarts()
