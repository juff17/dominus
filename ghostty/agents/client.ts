// The clients' side of the agent watch, which runs in dominusd: start
// dominusd, stay registered so it keeps running, and follow state.json.

import { spawn as spawnProc } from 'node:child_process'
import { type FSWatcher, mkdirSync, readFileSync, unlinkSync, watch, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readJsonFile, writeAtomic } from '../core/json.ts'
import { logger, onceLogger, warnOnce } from '../core/log.ts'
import { file } from '../core/contract.ts'
import { RUN, conf } from '../core/paths.ts'
import { alivePid } from '../core/procfs.ts'
import type { AgentdState } from './tick.ts'

const log = logger('client')

type Detached = { pid?: number; on(event: 'error', fn: (err: Error) => void): unknown; unref(): void }
export type SpawnDetached = (cmd: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => Detached

// A copy started while another is starting finds the pid file taken and exits.
export function ensureDaemon(spawn: SpawnDetached = spawnProc): void {
  const pidFile = file('dominusdPid')
  let pid = 0
  try {
    pid = Number(readFileSync(pidFile, 'utf8'))
  } catch (err) {
    warnOnce(log, 'dominusd pid unreadable', err, { path: pidFile })
  }
  if (alivePid(pid)) return
  // This Node, which runs TypeScript, rather than bin/dominusd's search for one.
  const cmd = [process.execPath, conf('daemon/dominusd.ts')]
  const child = spawn(cmd[0], cmd.slice(1), { detached: true, stdio: 'ignore' })
  // Node can't start it (no such file, out of processes): the next check
  // tries again, so this only says why the board stays empty.
  child.on('error', err => warnOnce(log, 'dominusd not started', err, { cmd }))
  child.unref()
  log.info('dominusd starting', { pid: child.pid, stalePid: pid || undefined })
}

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

// Checks every few seconds that agentd still runs: it exits when it finds no
// clients for a while, and a client can outlive a crash of it. The returned
// stop function is for tests; the hub and the rail follow until they exit.
export function follow(onState: (state: AgentdState) => void, spawn: SpawnDetached = spawnProc): () => void {
  const me = join(RUN, 'clients', String(process.pid))
  // Every check, so a runtime folder cleared under a long-lived client gets
  // its registration back. A failure costs only agentd's company: it may
  // exit thinking no one follows, and the next check starts it again.
  const register = () => {
    try {
      mkdirSync(join(RUN, 'clients'), { recursive: true })
      writeFileSync(me, '')
    } catch (err) {
      warnOnce(log, 'client not registered', err, { path: me })
    }
  }
  register()
  process.on('exit', () => {
    try {
      unlinkSync(me)
    } catch (err) {
      warnOnce(log, 'client file not removed', err, { path: me })
    }
  })
  ensureDaemon(spawn)
  let at = 0
  const check = () => {
    const s = readState()
    if (s && s.at !== at) {
      at = s.at
      onState(s)
    }
  }
  // Without the watch, the three-second check below still follows, and
  // watches again: a watch fails when the runtime folder goes from under a
  // long-lived client, and an 'error' with no listener would crash it.
  let watcher: FSWatcher | null = null
  const rewatch = () => {
    if (watcher) return
    try {
      const w = watch(RUN, (_, name) => name === 'state.json' && check())
      w.on('error', err => {
        warnOnce(log, 'state watch failed', err, { path: RUN })
        w.close()
        if (watcher === w) watcher = null
      })
      watcher = w
    } catch (err) {
      warnOnce(log, 'state not watched', err, { path: RUN })
    }
  }
  rewatch()
  const timer = setInterval(() => {
    register()
    rewatch()
    ensureDaemon(spawn)
    check()
  }, 3000)
  check()
  return () => {
    clearInterval(timer)
    watcher?.close()
  }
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
