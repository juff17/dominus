import { num, str } from '../../core/json.ts'
import { Level, type Logger, errorMessage } from '../../core/log.ts'
import { isReadable, parsePlace } from '../../core/log-place.ts'
import type { LogLine } from '../../core/logline.ts'
import { linesOf } from './store.ts'
import { type Marks, type WakeRule, readMarks, readRules } from './wake.ts'

export const WatcherState = { Running: 'running', Stopped: 'stopped', Failed: 'failed' } as const
export type WatcherState = (typeof WatcherState)[keyof typeof WatcherState]
export type Watcher = {
  id: string
  jobId: string
  session: string
  cwd: string
  prompt: string
  place: string
  name: string
  reads: string[]
  wakeOn: WakeRule[]
  quietAbout: string
  doing: string
  doingAt: number
  lines: LogLine[]
  until: number | null
  startedAt: number
  endedAt: number | null
  state: WatcherState
  why: string
  marks: Marks | null
  blindNote: string
  resumes: number[]
  isWaiting: boolean
}

const STATES: readonly WatcherState[] = [WatcherState.Running, WatcherState.Stopped, WatcherState.Failed]
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const rulesOf = (id: string, v: unknown, log: Pick<Logger, 'warn'>): WakeRule[] => {
  try {
    return readRules(v)
  } catch (err) {
    log.warn('saved wake rules unreadable', { id, err: errorMessage(err) })
    return DEFAULT_RULES
  }
}
const readsOf = (id: string, v: unknown, log: Pick<Logger, 'warn'>): string[] =>
  strings(v).filter(place => {
    const problem = placeProblem(place)
    if (problem) log.warn('saved place unreadable', { id, place, err: problem })
    return !problem
  })
export const DEFAULT_RULES: WakeRule[] = [{ on: 'lines', level: Level.Error }]

export const watcherOf = (log: Pick<Logger, 'warn'>) => (v: Record<string, unknown>): Watcher | null =>
  /^w[a-z0-9]{4,12}$/.test(str(v.id))
    ? {
        id: str(v.id),
        jobId: str(v.jobId),
        session: str(v.session),
        cwd: str(v.cwd),
        prompt: str(v.prompt),
        place: str(v.place),
        name: str(v.name),
        reads: readsOf(str(v.id), v.reads, log),
        wakeOn: rulesOf(str(v.id), v.wakeOn, log),
        quietAbout: str(v.quietAbout),
        doing: str(v.doing),
        doingAt: num(v.doingAt),
        lines: linesOf(v.lines),
        until: num(v.until) || null,
        startedAt: num(v.startedAt),
        endedAt: num(v.endedAt) || null,
        state: STATES.find(s => s === v.state) ?? WatcherState.Stopped,
        why: str(v.why),
        marks: readMarks(v.marks),
        blindNote: str(v.blindNote),
        resumes: Array.isArray(v.resumes) ? v.resumes.map(num).filter(Boolean) : [],
        isWaiting: v.isWaiting === true,
      }
    : null

export function placeProblem(text: string): string | null {
  try {
    return isReadable(parsePlace(text)) ? null : 'It names no service to read'
  } catch (err) {
    return errorMessage(err)
  }
}
