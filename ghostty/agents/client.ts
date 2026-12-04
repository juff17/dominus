// The marks dominusd's services leave for the agent watch (reviewed,
// stopped), which it reads back on its next tick.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeAtomic } from '../core/json.ts'
import { logger, warnOnce } from '../core/log.ts'
import { file } from '../core/contract.ts'
import { RUN } from '../core/paths.ts'

const log = logger('client')

// So the monitor leaves the board at once rather than lingering as ended.
// The session sees only that its watcher died and re-arms it; the request
// in stop-requests/ makes the watcher it starts say the user stopped it
// (hub-plugin/lib/py/agent_hub/stops.py), which mustn't read half a
// command, so each is written whole.
export function markStopped(sessionId: string, task: string, command: string): void {
  const name = `${sessionId}.${task}`
  // stop-requests/ is the contract's (stops.py reads it); stopped/ is the
  // watch's own.
  for (const [dir, text] of [[join(RUN, 'stopped'), ''], [file('stopRequests'), command]]) {
    const path = join(dir, name)
    try {
      writeAtomic(path, text)
    } catch (err) {
      warnOnce(log, 'stop mark not written', err, { path })
    }
  }
}

export function markReviewed(id: string): void {
  const path = join(RUN, 'reviewed', id)
  try {
    mkdirSync(join(RUN, 'reviewed'), { recursive: true })
    writeFileSync(path, '')
  } catch (err) {
    warnOnce(log, 'review mark not written', err, { path })
  }
}
