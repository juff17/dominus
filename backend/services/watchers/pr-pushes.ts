import type { Logger } from '../../core/log.ts'
import { handoffEvents } from '../../core/prompts/monitor.ts'
import { handoffsFile, readHandoffs } from '../monitors/handoff.ts'
import { supersede } from './babysit.ts'
import { type Emit, type State, errFields, isSystemError } from '../../agents/watching/shared.ts'

export function supersedeOlder(key: string, head: string, emit: Emit, log: Logger): void {
  let gone: string[] = []
  try {
    gone = supersede(key, head)
  } catch (err) {
    if (!isSystemError(err)) throw err
    log.warn('proposals not superseded', errFields(err))
    return
  }
  if (!gone.length) return
  emit('superseded', `withdrew ${gone.length} waiting approval(s) for an older head's pipeline: ${gone.join(', ')}`)
  log.info('proposals superseded', { head, gone: gone.length })
}

export function tellHandoffs(url: string, state: State, session: string, emit: Emit, log: Logger): boolean {
  const all = readHandoffs(url, handoffsFile(), log)
  const newest = Math.max(0, ...all.map(h => h.at))
  const told = state.handoffAt
  if (typeof told === 'number') {
    if (newest <= told) return false
    for (const h of all) if (h.at > told && h.session !== session) for (const line of handoffEvents(h)) emit('handoff', line)
  }
  state.handoffAt = newest
  return true
}
