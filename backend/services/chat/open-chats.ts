import { statSync } from 'node:fs'
import { errCode, logger, warnOnce } from '../../core/log.ts'
import { type Capped, type PathWatch, atMostEvery, watchPath } from '../../core/watching.ts'

const log = logger('chat')

const WATCHED_MS = 15_000
const SOONEST_MS = 60
const MOST_WATCHED = 12
const MOST_MISSED = 2

type OpenChat = { path: string; watch: PathWatch; soon: Capped; end: NodeJS.Timeout; size: number; isHeard: boolean; missed: number }
export type OpenChats = { asked: (id: string, path: string | null) => boolean }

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
    c.watch.stop()
    log.debug('chat no longer watched', { id })
  }

  function open(id: string, path: string): OpenChat {
    const soon = atMostEvery(SOONEST_MS, () => {
      c.watch.look()
      tell(id)
    })
    const watch = watchAt(path, () => {
      if (isAsking) return
      c.isHeard = true
      soon.ask()
    })
    const c: OpenChat = { path, watch, soon, end: setTimeout(() => close(id), forMs).unref(), size: sizeOf(path), isHeard: true, missed: 0 }
    chats.set(id, c)
    log.debug('chat watched', { id, path })
    for (const old of [...chats.keys()].slice(0, Math.max(0, chats.size - MOST_WATCHED))) close(old)
    return c
  }

  function look(id: string, path: string): void {
    isAsking = true
    try {
      const c = chats.get(id) ?? open(id, path)
      c.watch.look()
    } catch (err) {
      warnOnce(log, 'chat not watched', err, { id, path })
      close(id)
    } finally {
      isAsking = false
    }
  }

  return {
    asked: (id, path) => {
      if (chats.get(id)?.path !== path) close(id)
      if (!path) return false
      look(id, path)
      const c = chats.get(id)
      if (!c) return false
      c.end.refresh()
      const size = sizeOf(path)
      if (c.isHeard) c.missed = 0
      else if (size !== c.size) c.missed++
      Object.assign(c, { size, isHeard: false })
      return c.watch.isOn() && c.missed < MOST_MISSED
    },
  }
}
