import { join } from 'node:path'
import { writeAtomic } from '../core/json.ts'
import { logger, warnOnce } from '../core/log.ts'
import { file } from '../core/contract.ts'
import { REVIEWED, STOPPED } from '../core/paths.ts'
import { stateFolder } from '../core/state-file.ts'

const log = logger('client')

export function markStopped(sessionId: string, task: string, command: string): void {
  const name = `${sessionId}.${task}`
  for (const [dir, text] of [[STOPPED, ''], [file('stopRequests'), command]]) {
    const path = join(dir, name)
    try {
      writeAtomic(path, text)
    } catch (err) {
      warnOnce(log, 'stop mark not written', err, { path })
    }
  }
}

export function markReviewed(id: string): void {
  const path = join(REVIEWED, id)
  try {
    stateFolder(REVIEWED).write(id, undefined)
  } catch (err) {
    warnOnce(log, 'review mark not written', err, { path })
  }
}
