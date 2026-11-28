// The sessions Claude Code says are running, from ~/.claude/sessions/.

import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord, maybeNum, maybeStr, readJsonFile, str } from '../core/json.ts'
import { logger, onceLogger, warnOnce } from '../core/log.ts'
import { procStart, readStat } from '../core/procfs.ts'

const log = logger('agentd')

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

// A session file outlives a crashed process, and a pid can be reused, so the
// process must still be the one that wrote it.
export function sessions(dir: string, stat: (pid: number) => string = readStat): Session[] {
  let names: string[] = []
  try {
    names = readdirSync(dir).filter(n => n.endsWith('.json'))
  } catch (err) {
    warnOnce(log, 'sessions folder unreadable', err, { path: dir })
    return []
  }
  const list: Session[] = []
  for (const name of names) {
    const path = join(dir, name)
    // A file gone since the listing is a session that ended: no news.
    const v = readJsonFile(path, onceLogger(log), 'session file skipped')
    if (v === undefined) continue
    try {
      const s = toSession(v)
      if (!s) {
        warnOnce(log, 'session file skipped', new Error('not a session object'), { path })
        continue
      }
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
