// The sessions Claude Code says are running, from ~/.claude/sessions/.

import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord, maybeNum, maybeStr, readJsonFile, str } from '../core/json.ts'
import { logger, onceLogger, warnOnce } from '../core/log.ts'
import { procStart, readStat } from '../core/procfs.ts'

const log = logger('watch')

// ~/.claude/sessions/<pid>.json, the fields the hub reads.
export type Session = {
  sessionId: string
  pid: number
  cwd: string
  // interactive, or bg or background for a background job
  kind?: string
  // busy, waiting or idle
  status?: string
  statusUpdatedAt?: number
  startedAt?: number
  // The process's start time, from its /proc stat, when the file was written.
  procStart?: string | number
  // In Claude Code's words.
  waitingFor?: string
  name?: string
  // derived when name is only the folder's
  nameSource?: string
  // A background job's id, and the job a tab parked its conversation in.
  jobId?: string
  parkedJobId?: string
  // <session>:<window id>.<pane id> on the tmux server it started in
  tmux?: string
}

// Claude always writes cwd; one without reads as ''.
function toSession(v: unknown): Session | null {
  if (!isRecord(v)) return null
  const { sessionId, pid } = v
  if (typeof sessionId !== 'string' || !sessionId || typeof pid !== 'number' || !pid) return null
  const procStart = typeof v.procStart === 'number' ? v.procStart : maybeStr(v.procStart)
  return {
    sessionId,
    pid,
    cwd: str(v.cwd),
    kind: maybeStr(v.kind),
    status: maybeStr(v.status),
    statusUpdatedAt: maybeNum(v.statusUpdatedAt),
    startedAt: maybeNum(v.startedAt),
    procStart,
    waitingFor: maybeStr(v.waitingFor),
    name: maybeStr(v.name),
    nameSource: maybeStr(v.nameSource),
    jobId: maybeStr(v.jobId),
    parkedJobId: maybeStr(v.parkedJobId),
    tmux: maybeStr(v.tmux),
  }
}

// Each file's last good read. Claude Code rewrites a session file in place,
// so a tick can catch it half written: the session it read last stands in
// for a few seconds, rather than the agent leaving every client's board for
// a tick (and its transcript being read again from the start).
const lastGood = new Map<string, { s: Session; at: number }>()
const HALF_WRITTEN_MS = 3000

// A session file outlives a crashed process, and a pid can be reused, so the
// process must still be the one that wrote it.
export function sessions(dir: string, stat: (pid: number) => string = readStat, now = Date.now()): Session[] {
  let names: string[] = []
  try {
    names = readdirSync(dir).filter(n => n.endsWith('.json'))
  } catch (err) {
    warnOnce(log, 'sessions folder unreadable', err, { path: dir })
    return []
  }
  const list: Session[] = []
  const listed = new Set(names.map(n => join(dir, n)))
  for (const path of lastGood.keys()) if (path.startsWith(`${dir}/`) && !listed.has(path)) lastGood.delete(path)
  for (const name of names) {
    const path = join(dir, name)
    // A file gone since the listing is a session that ended: no news.
    const v = readJsonFile(path, onceLogger(log), 'session file skipped')
    const had = lastGood.get(path)
    const held = v === undefined && had && now - had.at < HALF_WRITTEN_MS && existsSync(path) ? had.s : undefined
    if (v === undefined && !held) continue
    try {
      const s = held ?? toSession(v)
      if (!s) {
        warnOnce(log, 'session file skipped', new Error('not a session object'), { path })
        continue
      }
      if (!held) lastGood.set(path, { s, at: now })
      const start = procStart(stat(s.pid))
      if (s.procStart && String(s.procStart) !== start) continue
      list.push(s)
    } catch (err) {
      // A session whose process is gone has no /proc stat: ENOENT, debug.
      warnOnce(log, 'session file skipped', err, { path })
    }
  }
  return list
}
