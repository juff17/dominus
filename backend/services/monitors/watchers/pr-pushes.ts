import type { Logger } from '../../../core/log.ts'
import { handoffEvents } from '../../../core/prompts/monitor.ts'
import type { SavedHandoff } from '../../../server/module.ts'
import { type Desk, Unreachable, withdrawn } from './desk.ts'
import type { Emit, State } from '../../../agents/watching/shared.ts'

export async function supersedeOlder(desk: Desk, pr: string, head: string, emit: Emit, log: Logger): Promise<void> {
  const gone = await withdrawn(desk, { what: 'older', pr, head }, log)
  if (!gone.length) return
  emit('superseded', `withdrew ${gone.length} waiting approval(s) for an older head's pipeline: ${gone.join(', ')}`)
  log.info('proposals superseded', { head, gone: gone.length })
}

export async function tellHandoffs(desk: Desk, url: string, state: State, session: string, emit: Emit, log: Logger): Promise<boolean> {
  let all: SavedHandoff[]
  try {
    all = await desk.handoffs(url)
  } catch (err) {
    if (!(err instanceof Unreachable)) throw err
    log.debug('handoffs not read', { err: err.message })
    return false
  }
  const newest = Math.max(0, ...all.map(h => h.at))
  const told = state.handoffAt
  if (typeof told === 'number') {
    if (newest <= told) return false
    for (const h of all) if (h.at > told && h.session !== session) for (const line of handoffEvents(h)) emit('handoff', line)
  }
  state.handoffAt = newest
  return true
}
