// What the agent watch (in dominusd) leaves on disk and reads back: its
// state.json, and the marks a client leaves for it (reviewed, stopped).

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readJsonFile, writeAtomic } from '../core/json.ts'
import { logger, onceLogger, warnOnce } from '../core/log.ts'
import { RUN } from '../core/paths.ts'
import type { AgentdState } from './tick.ts'

const log = logger('client')

// agentd writes state.json, so only its outline is checked: a file that
// parses to something else is one being replaced by another version.
const isState = (v: unknown): v is AgentdState =>
  typeof v === 'object' && v !== null && 'at' in v && typeof v.at === 'number' && 'agents' in v && Array.isArray(v.agents)

export function readState(): AgentdState | null {
  const path = join(RUN, 'state.json')
  const state = readJsonFile(path, onceLogger(log), 'state unreadable')
  if (isState(state)) return state
  if (state !== undefined) warnOnce(log, 'state unreadable', new Error('not an agentd state'), { path })
  return null
}

// So the monitor leaves the board at once rather than lingering as ended.
// The session sees only that its watcher died and re-arms it; the request
// in stop-requests/ makes the watcher it starts say the user stopped it
// (hub-plugin/lib/py/agent_hub/stops.py), which mustn't read half a
// command, so each is written whole.
export function markStopped(sessionId: string, task: string, command: string): void {
  const name = `${sessionId}.${task}`
  for (const [dir, text] of [['stopped', ''], ['stop-requests', command]]) {
    const path = join(RUN, dir, name)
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
