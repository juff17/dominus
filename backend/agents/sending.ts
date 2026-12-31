import { unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, rec, writeAtomic } from '../core/json.ts'
import { errCode, logger, warnOnce } from '../core/log.ts'
import { RUN } from '../core/paths.ts'
import { runningHere, runningNow } from './proposals.ts'

const log = logger('dominusd')
export const SENDING = join(RUN, 'dominusd.sending')

export function markSending(path = SENDING): void {
  try {
    writeAtomic(path, JSON.stringify(runningHere(Date.now(), 'dominusd')))
  } catch (err) {
    log.error('sending not marked', { path, err })
  }
}

export type Sender = { pid: number; start?: unknown }

export function sender(path = SENDING): Sender | null {
  const r = readJson(path)
  if (!r.found) {
    if (!r.missing) warnOnce(log, 'sending mark unreadable', r.err, { path })
    return null
  }
  const { pid, start } = rec(r.value)
  return typeof pid === 'number' && runningNow({ pid, start }) ? { pid, start } : null
}

export function dropSendingMark(path = SENDING): void {
  if (sender(path)?.pid !== process.pid) return
  try {
    unlinkSync(path)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('sending mark not removed', { path, err })
  }
}
