import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord, maybeNum, maybeStr, readJsonFile, str } from '../core/json.ts'
import { logger, onceLogger, warnOnce } from '../core/log.ts'
import { procStart, readStat } from '../core/procfs.ts'

const log = logger('watch')

export type Session = {
  sessionId: string
  pid: number
  cwd: string
  kind?: string
  entrypoint?: string
  status?: string
  statusUpdatedAt?: number
  startedAt?: number
  procStart?: string | number
  waitingFor?: string
  name?: string
  nameSource?: string
  jobId?: string
  parkedJobId?: string
  tmux?: string
}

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
    entrypoint: maybeStr(v.entrypoint),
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

export const isHeadless = (s: Session): boolean => s.entrypoint === 'sdk-cli' && !s.jobId

export function launchPrompt(claudeDir: string, jobId: string | undefined): string {
  if (!jobId) return ''
  const job = readJsonFile(join(claudeDir, 'jobs', jobId, 'state.json'), onceLogger(log), 'job file unreadable')
  return isRecord(job) ? str(job.intent) : ''
}

const lastGood = new Map<string, { s: Session; at: number }>()
const HALF_WRITTEN_MS = 3000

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
      warnOnce(log, 'session file skipped', err, { path })
    }
  }
  return list
}
