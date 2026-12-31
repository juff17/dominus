import { statSync } from 'node:fs'
import { errCode, logger, warnOnce } from '../../core/log.ts'
import { type Capped, type PathWatch, atMostEvery, watchPath } from '../../core/watching.ts'

const log = logger('chat')

const WATCHED_MS = 15_000
const SOONEST_MS = 60
const MOST_WATCHED = 12
const MOST_MISSED = 2

type OpenChat = { path: string; watches: Map<string, PathWatch>; soon: Capped; end: NodeJS.Timeout; size: number; isHeard: boolean; missed: number }
export type OpenChats = { asked: (id: string, paths: readonly string[]) => boolean; covers: (id: string, paths: readonly string[]) => boolean }

function sizeOf(path: string): number {
  try {
    return statSync(path).size
  } catch (err) {
    if (errCode(err) !== 'ENOENT') warnOnce(log, 'transcript size unreadable', err, { path })
    return -1
  }
}

export function openChats(tell: (id: string) => void, { forMs = WATCHED_MS, watch: watchAt = watchPath } = {}): OpenChats {
  const chats = new Map<string, OpenChat>()
  let isAsking = false

  function close(id: string): void {
    const c = chats.get(id)
    if (!c) return
    chats.delete(id)
    clearTimeout(c.end)
    c.soon.stop()
    for (const w of c.watches.values()) w.stop()
    log.debug('chat no longer watched', { id })
  }

  function open(id: string, path: string): OpenChat {
    const soon = atMostEvery(SOONEST_MS, () => {
      for (const w of c.watches.values()) w.look()
      tell(id)
    })
    const c: OpenChat = { path, watches: new Map(), soon, end: setTimeout(() => close(id), forMs).unref(), size: sizeOf(path), isHeard: true, missed: 0 }
    chats.set(id, c)
    log.debug('chat watched', { id, path })
    for (const old of [...chats.keys()].slice(0, Math.max(0, chats.size - MOST_WATCHED))) close(old)
    return c
  }

  function look(id: string, paths: readonly string[]): void {
    isAsking = true
    try {
      const c = chats.get(id) ?? open(id, paths[0])
      for (const path of paths) {
        const w = c.watches.get(path)
        if (w) w.look()
        else c.watches.set(path, watchAt(path, () => {
          if (isAsking) return
          if (path === c.path) c.isHeard = true
          c.soon.ask()
        }))
      }
    } catch (err) {
      warnOnce(log, 'chat not watched', err, { id, path: paths[0] })
      close(id)
    } finally {
      isAsking = false
    }
  }

  const covers = (id: string, paths: readonly string[]): boolean => {
    const c = chats.get(id)
    return c !== undefined && c.missed < MOST_MISSED && paths.every(path => c.watches.get(path)?.isOn())
  }

  return {
    asked: (id, paths) => {
      if (chats.get(id)?.path !== paths[0]) close(id)
      if (!paths.length) return false
      look(id, paths)
      const c = chats.get(id)
      if (!c) return false
      c.end.refresh()
      const size = sizeOf(c.path)
      if (c.isHeard) c.missed = 0
      else if (size !== c.size) c.missed++
      Object.assign(c, { size, isHeard: false })
      return covers(id, paths)
    },
    covers,
  }
}
