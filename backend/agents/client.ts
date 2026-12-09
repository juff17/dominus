import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeAtomic } from '../core/json.ts'
import { logger, warnOnce } from '../core/log.ts'
import { file } from '../core/contract.ts'
import { REVIEWED, STOPPED } from '../core/paths.ts'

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
    mkdirSync(REVIEWED, { recursive: true })
    writeFileSync(path, '')
  } catch (err) {
    warnOnce(log, 'review mark not written', err, { path })
  }
}
