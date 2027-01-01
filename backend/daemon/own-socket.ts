import { statSync, unlinkSync } from 'node:fs'
import { errCode, logger, warnOnce } from '../core/log.ts'

const log = logger('dominusd')
const GONE = 'gone'

export type OwnSocket = { isOurs: () => boolean; close: () => void; remove: () => void }

function idOf(path: string): string {
  const st = statSync(path, { throwIfNoEntry: false })
  return st ? `${st.ino}:${st.birthtimeMs}` : GONE
}

export function ownSocket(path: string, server: { close: () => unknown }): OwnSocket {
  const bound = idOf(path)
  const now = (): string => {
    try {
      return idOf(path)
    } catch (err) {
      warnOnce(log, 'socket not looked at', err, { path })
      return bound
    }
  }
  return {
    isOurs: () => now() === bound,
    close: () => {
      if ([bound, GONE].includes(now())) server.close()
      else log.warn('socket left to the one that took its place', { path })
    },
    remove: () => {
      if (now() !== bound) return
      try {
        unlinkSync(path)
      } catch (err) {
        if (errCode(err) !== 'ENOENT') log.warn('socket not removed', { path, err })
      }
    },
  }
}
