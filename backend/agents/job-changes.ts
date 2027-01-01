import { type Stats, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as othersTurn } from 'node:timers/promises'
import { isRecord, readJsonFile, str } from '../core/json.ts'
import { errCode, logger, onceLogger, warnOnce } from '../core/log.ts'
import { type Session, isHeadless } from './sessions.ts'
import { type Job, isFinished } from './stopped.ts'

const log = logger('watch')
const SLICE_MS = 2

export const LOOK_MS = 3000
const ListAgain = { Now: 0, Blind: LOOK_MS, Soon: 5000, Anyway: 30_000 } as const

type Mark = { stamp: string; state: string | null; listed: string }
type Marks = ReadonlyMap<string, Mark>
export type JobLook = { isBlind: boolean; marks: Marks; sessions: string; sessionIds: ReadonlySet<string>; jobIds: ReadonlySet<string> }

export type JobChanges = {
  look(sessions: readonly Session[], at: number): Promise<JobLook | null>
  listed(look: JobLook, jobs: readonly Job[]): void
  failed(at: number): void
}

const stampOf = (st: Stats): string => `${st.mtimeMs}:${st.ino}:${st.size}`

function markOf(file: string, had: Mark | undefined): Mark | null {
  let stamp = ''
  try {
    const st = statSync(file, { throwIfNoEntry: false })
    if (!st) return null
    stamp = stampOf(st)
  } catch (err) {
    warnOnce(log, 'job file unreadable', err, { path: file })
    return { stamp, state: null, listed: stamp }
  }
  if (had?.stamp === stamp && had.state !== null) return had
  const v = readJsonFile(file, onceLogger(log), 'job file unreadable')
  if (!isRecord(v)) return { stamp, state: null, listed: stamp }
  return { stamp, state: str(v.state), listed: JSON.stringify([v.state, v.sessionId, v.name, v.nameSource, v.cwd, v.worktreePath, v.worktreeBranch]) }
}

function jobIdsIn(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch (err) {
    if (errCode(err) === 'ENOENT') return []
    throw err
  }
}

async function marksIn(dir: string, had: Marks): Promise<Marks> {
  const marks = new Map<string, Mark>()
  let since = performance.now()
  for (const id of jobIdsIn(dir)) {
    const mark = markOf(join(dir, id, 'state.json'), had.get(id))
    if (mark) marks.set(id, mark)
    if (performance.now() - since < SLICE_MS) continue
    // ast-grep-ignore: await-in-loop
    await othersTurn()
    since = performance.now()
  }
  return marks
}

export function jobChanges(claudeDir: string): JobChanges {
  const dir = join(claudeDir, 'jobs')
  let marks: Marks = new Map()
  let isBlind = false
  let seen: JobLook | null = null
  let rest: number = ListAgain.Anyway
  let hasFailed = false
  let listedAt = Number.NEGATIVE_INFINITY

  async function readMarks(): Promise<void> {
    try {
      marks = await marksIn(dir, marks)
      isBlind = false
    } catch (err) {
      warnOnce(log, 'jobs folder unreadable', err, { path: dir })
      isBlind = true
    }
  }

  function waitFor(now: JobLook): number {
    if (hasFailed) return ListAgain.Soon
    if (!seen) return ListAgain.Now
    if (now.sessions !== seen.sessions) return ListAgain.Now
    const before = seen.marks
    const changed = [...new Set([...before.keys(), ...now.marks.keys()])].filter(id => before.get(id)?.listed !== now.marks.get(id)?.listed)
    if (changed.some(id => !now.jobIds.has(id))) return ListAgain.Now
    return Math.min(rest, now.isBlind ? ListAgain.Blind : rest, changed.length ? ListAgain.Soon : rest)
  }

  async function look(list: readonly Session[], at: number): Promise<JobLook | null> {
    await readMarks()
    const agents = list.filter(s => !isHeadless(s))
    const now: JobLook = {
      isBlind,
      marks,
      sessions: agents.map(s => `${s.sessionId}:${s.pid}`).sort().join(' '),
      sessionIds: new Set(agents.map(s => s.sessionId)),
      jobIds: new Set(agents.flatMap(s => s.jobId ?? [])),
    }
    if (at - listedAt < waitFor(now)) return null
    listedAt = at
    return now
  }

  function restAfter(look: JobLook, jobs: readonly Job[]): number {
    const runs = (j: Job): boolean => look.jobIds.has(j.id) || look.sessionIds.has(j.sessionId)
    const isUnseen = (j: Job): boolean => {
      const mark = look.marks.get(j.id)
      if (mark) return mark.state === null
      return j.live ? !runs(j) : !isFinished(j)
    }
    if (look.isBlind || jobs.some(isUnseen)) return ListAgain.Blind
    const agrees = (j: Job): boolean => (j.live ? runs(j) : !look.jobIds.has(j.id) && (look.marks.get(j.id)?.state ?? j.state) === j.state)
    return jobs.every(agrees) ? ListAgain.Anyway : ListAgain.Soon
  }

  return {
    look,
    listed: (look, jobs) => {
      seen = look
      hasFailed = false
      rest = restAfter(look, jobs)
      log.debug('jobs listed', { jobs: jobs.length, nextMs: rest })
    },
    failed: at => {
      hasFailed = true
      listedAt = at
    },
  }
}
