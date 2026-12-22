import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { type JsonRecord, isRecord, readJsonFile, writeAtomic } from '../../core/json.ts'
import { type Logger, errCode } from '../../core/log.ts'
import { alivePid, argvOf, parentPid, procStart, programOf, readStat, startedAt } from '../../core/procfs.ts'
import type { HookedCoder } from './coder.ts'

const MOST_UP = 8

export type RecordWorld = {
  dir: string
  now: () => number
  stat: (pid: number) => string
  argv: (pid: number) => string[]
  bornAt: (stat: string, now: number) => number
  isAlive: (pid: number) => boolean
  log: Pick<Logger, 'debug' | 'warn'>
}

export const recordWorld = (dir: string, log: RecordWorld['log']): RecordWorld => ({ dir, log, now: Date.now, stat: readStat, argv: argvOf, bornAt: startedAt, isAlive: alivePid })

function processOf(program: string, from: number, stat: RecordWorld['stat']): { pid: number; stat: string } | null {
  let pid = from
  for (let i = 0; i < MOST_UP && pid > 1; i++) {
    const s = stat(pid)
    if (programOf(s) === program) return { pid, stat: s }
    pid = parentPid(s)
  }
  return null
}

function dropEnded(w: RecordWorld): void {
  let names: string[] = []
  try {
    names = readdirSync(w.dir)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') throw err
  }
  for (const name of names) {
    const pid = Number(name.match(/^(\d+)\.json$/)?.[1])
    if (pid && !w.isAlive(pid)) rmSync(join(w.dir, name), { force: true })
  }
}

export function recordSession(coder: HookedCoder, event: JsonRecord, from: number, pane: string, w: RecordWorld): boolean {
  const s = coder.sessionOf(event)
  if (!s) return false
  const p = processOf(coder.program, from, w.stat)
  if (!p) {
    w.log.warn('agent process not found', { id: s.sessionId, pid: from, coder: coder.id })
    return false
  }
  const path = join(w.dir, `${p.pid}.json`)
  const start = procStart(p.stat)
  const read = readJsonFile(path, w.log, 'session file unreadable')
  const had = isRecord(read) && read.sessionId === s.sessionId && read.procStart === start ? read : null
  if (had && had.status === s.status && had.cwd === s.cwd) return false
  const now = w.now()
  if (!had) dropEnded(w)
  const body = {
    ...s,
    coder: coder.id,
    pid: p.pid,
    procStart: start,
    startedAt: had?.startedAt ?? w.bornAt(p.stat, now),
    statusUpdatedAt: had?.status === s.status ? had.statusUpdatedAt : now,
    ...(coder.isHeadless(w.argv(p.pid)) ? { entrypoint: 'sdk-cli' } : {}),
    ...(pane ? { tmux: pane } : {}),
  }
  writeAtomic(path, JSON.stringify(body))
  w.log.debug('session recorded', { id: s.sessionId, pid: p.pid, coder: coder.id, status: s.status })
  return true
}
