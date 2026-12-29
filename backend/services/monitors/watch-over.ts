import { startedToWatch } from '../../agents/board.ts'
import { type Agent, AgentState, MonitorState } from '../../agents/classify.ts'
import { rec } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { own } from '../../core/own.ts'
import { readStateFile, writeStateFile } from '../../core/state-file.ts'
import { Closable } from '../agents.ts'
import type { Result } from '../result.ts'
import { MonitorKind, kindOf } from './rows.ts'

export const IDLE_MS = 5 * 60_000
export const KEEP_MS = 7 * 24 * 3600_000

const WatchEnd = { Fine: 'fine', Failed: 'failed' } as const
type WatchEnd = (typeof WatchEnd)[keyof typeof WatchEnd]

const LAST_TAGS: Partial<Record<MonitorKind, ReadonlySet<string>>> = {
  [MonitorKind.Pr]: new Set(['merged', 'closed', 'done']),
  [MonitorKind.Pipe]: new Set(['pipeline', 'superseded', 'stopped']),
}
const PASSED = /^\[pipeline\] (?:passed|skipped)(?!\S)/

type Watcher = Pick<Agent, 'prompt' | 'watcher' | 'monitors'>

const isWatching = (a: Pick<Agent, 'monitors'>): boolean => a.monitors.some(m => m.state !== MonitorState.Ended)

export function watchEnd(a: Watcher): WatchEnd | null {
  if (!(a.watcher || startedToWatch(a.prompt)) || isWatching(a)) return null
  const last = [...a.monitors].sort((x, y) => y.startedAt - x.startedAt)[0]
  if (!last?.event) return null
  const { tag, line } = last.event
  if (!own(LAST_TAGS, kindOf({ ...last, agent: a }))?.has(tag)) return null
  return tag === 'stopped' || (tag === 'pipeline' && !PASSED.test(line)) ? WatchEnd.Failed : WatchEnd.Fine
}

type Over = { end: WatchEnd; at: number }
type Saved = { over: Record<string, Over>; closed: Record<string, number> }

const isOver = (v: unknown): v is Over => {
  const o = rec(v)
  return (o.end === WatchEnd.Fine || o.end === WatchEnd.Failed) && typeof o.at === 'number'
}

const parseSaved = (v: unknown): Saved => ({
  over: Object.fromEntries(Object.entries(rec(rec(v).over)).filter((e): e is [string, Over] => isOver(e[1]))),
  closed: Object.fromEntries(Object.entries(rec(rec(v).closed)).filter((e): e is [string, number] => typeof e[1] === 'number')),
})

export type WatchOverWorld = {
  agents: () => readonly Agent[]
  hasProposal: (a: Agent) => boolean
  closable: (a: Agent) => Closable
  close: (a: Agent) => Promise<Result>
  file: string
  now: () => number
  log: Pick<Logger, 'info' | 'warn' | 'error'>
}

export function closeOverWatches(w: WatchOverWorld): () => Promise<void> {
  const saved = readStateFile({ file: w.file, parse: parseSaved, log: w.log, unreadable: 'ended watches file unreadable' })
  const over = new Map(Object.entries(saved.over))
  const closed = new Map(Object.entries(saved.closed))
  let said = ''

  const save = () => {
    const now = w.now()
    for (const [id, o] of over) if (now - o.at > KEEP_MS) over.delete(id)
    for (const [id, at] of closed) if (now - at > KEEP_MS) closed.delete(id)
    const next: Saved = { over: Object.fromEntries(over), closed: Object.fromEntries(closed) }
    const text = JSON.stringify(next)
    if (text === said) return
    try {
      writeStateFile(w.file, { v: 1, ...next })
      said = text
    } catch (err) {
      w.log.warn('ended watches file not written', { path: w.file, err: errorMessage(err) })
    }
  }

  const track = (a: Agent) => {
    if (isWatching(a)) {
      over.delete(a.id)
      closed.delete(a.id)
      return
    }
    if (closed.has(a.id) || over.has(a.id)) return
    const end = watchEnd(a)
    if (end) over.set(a.id, { end, at: w.now() })
  }

  const isDue = (a: Agent): boolean => {
    const o = over.get(a.id)
    if (!o || a.stopped || a.pane || !a.jobId || w.closable(a) !== Closable.Yes) return false
    if (o.end === WatchEnd.Failed && a.state !== AgentState.Idle) return false
    return w.now() - Math.max(a.stateSince, o.at) >= IDLE_MS && !w.hasProposal(a)
  }

  async function finish(a: Agent): Promise<void> {
    try {
      const r = await w.close(a)
      if (r.code === 'cannot-close') return
      if (r.isOk) w.log.info('ended monitor closed', { id: a.id, title: a.title })
      else w.log.warn('ended monitor not closed', { id: a.id, err: r.message })
    } catch (err) {
      w.log.error('ended monitor not closed', { id: a.id, err: errorMessage(err) })
    }
    over.delete(a.id)
    closed.set(a.id, w.now())
  }

  return async () => {
    const agents = w.agents()
    for (const a of agents) track(a)
    await Promise.all(agents.filter(isDue).map(finish))
    save()
  }
}
