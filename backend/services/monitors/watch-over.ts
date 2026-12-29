import { type Agent, AgentState, MonitorState } from '../../agents/classify.ts'
import { rec } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { own } from '../../core/own.ts'
import { readStateFile, writeStateFile } from '../../core/state-file.ts'
import { Closable } from '../agents.ts'
import type { Result } from '../result.ts'
import { MonitorKind, kindOf, monitorUrl, promptPrUrl } from './rows.ts'

export const IDLE_MS = 5 * 60_000
const AGAIN_MS = 10 * 60_000
const KEEP_MS = 30 * 24 * 3600_000

const WatchEnd = { Fine: 'fine', Failed: 'failed' } as const
type WatchEnd = (typeof WatchEnd)[keyof typeof WatchEnd]

const LAST_TAGS: Partial<Record<MonitorKind, ReadonlySet<string>>> = {
  [MonitorKind.Pr]: new Set(['merged', 'closed', 'done']),
  [MonitorKind.Pipe]: new Set(['pipeline', 'superseded', 'stopped']),
}
const PASSED = /^\[pipeline\] (?:passed|skipped|canceled)(?!\S)/
const FAILED = /\bfailed\b/

type Watcher = Pick<Agent, 'prompt' | 'watcher' | 'monitors' | 'lastWatch'>

const isWatching = (a: Pick<Agent, 'monitors'>): boolean => a.monitors.some(m => m.state !== MonitorState.Ended && m.state !== MonitorState.Stale)

export function watchEnd(a: Watcher): WatchEnd | null {
  const last = a.lastWatch
  if (!a.watcher || isWatching(a)) return null
  if (!last) return kindOf({ kind: '', agent: a }) === MonitorKind.Pipe ? WatchEnd.Failed : null
  if (!last.event) return null
  const { tag, line } = last.event
  if (!own(LAST_TAGS, kindOf({ ...last, agent: a }))?.has(tag)) return null
  const hasFailed = tag === 'stopped' || (tag === 'pipeline' && !PASSED.test(line)) || (tag === 'done' && FAILED.test(line))
  return hasFailed ? WatchEnd.Failed : WatchEnd.Fine
}

const watchedPr = (a: Watcher): string => (a.lastWatch ? monitorUrl({ ...a.lastWatch, agent: a }) : promptPrUrl(a.prompt))

const parseClosed = (v: unknown): [string, number][] => Object.entries(rec(rec(v).closed)).filter((e): e is [string, number] => typeof e[1] === 'number')

export type WatchOverWorld = {
  agents: () => readonly Agent[]
  hasProposal: (a: Agent) => boolean
  isPrOver: (url: string) => Promise<boolean>
  closable: (a: Agent) => Closable
  close: (a: Agent) => Promise<Result>
  file: string
  now: () => number
  log: Pick<Logger, 'info' | 'warn' | 'error'>
}

export function closeOverWatches(w: WatchOverWorld): () => Promise<void> {
  const closed = new Map(readStateFile({ file: w.file, parse: parseClosed, log: w.log, unreadable: 'closed monitors file unreadable' }))
  const readAt = new Map<string, number>()
  const notBefore = new Map<string, number>()

  const save = () => {
    const now = w.now()
    for (const [id, at] of closed) if (now - at > KEEP_MS) closed.delete(id)
    try {
      writeStateFile(w.file, { v: 1, closed: Object.fromEntries(closed) })
    } catch (err) {
      w.log.warn('closed monitors file not written', { path: w.file, err: errorMessage(err) })
    }
  }

  const track = (a: Agent) => {
    if (a.state !== AgentState.Idle) readAt.delete(a.id)
    else if (!readAt.has(a.id)) readAt.set(a.id, w.now())
    if (!isWatching(a)) return
    notBefore.delete(a.id)
    if (closed.delete(a.id)) save()
  }

  const isResting = (a: Agent): boolean =>
    Boolean(a.watcher && a.jobId) &&
    !a.stopped &&
    !a.pane &&
    !isWatching(a) &&
    !closed.has(a.id) &&
    w.now() >= (notBefore.get(a.id) ?? 0) &&
    w.now() - Math.max(a.stateSince, a.lastWatch?.endedAt ?? 0) >= IDLE_MS &&
    w.closable(a) === Closable.Yes &&
    !w.hasProposal(a)

  async function isOver(a: Agent): Promise<boolean> {
    const end = watchEnd(a)
    if (end === WatchEnd.Fine) return true
    if (end === WatchEnd.Failed) return w.now() - (readAt.get(a.id) ?? w.now()) >= IDLE_MS
    const url = watchedPr(a)
    return url !== '' && (await w.isPrOver(url))
  }

  async function settle(a: Agent): Promise<void> {
    try {
      if (!(await isOver(a))) {
        if (!watchEnd(a)) notBefore.set(a.id, w.now() + AGAIN_MS)
        return
      }
      const r = await w.close(a)
      if (r.isOk) {
        closed.set(a.id, w.now())
        save()
        w.log.info('ended monitor closed', { id: a.id, title: a.title })
        return
      }
      if (r.code === 'cannot-close') return
      w.log.warn('ended monitor not closed', { id: a.id, err: r.message })
    } catch (err) {
      w.log.warn('ended monitor not closed', { id: a.id, err: errorMessage(err) })
    }
    notBefore.set(a.id, w.now() + AGAIN_MS)
  }

  return async () => {
    const agents = w.agents()
    const here = new Set(agents.map(a => a.id))
    for (const seen of [readAt, notBefore]) for (const id of seen.keys()) if (!here.has(id)) seen.delete(id)
    for (const a of agents) track(a)
    await Promise.all(agents.filter(isResting).map(settle))
  }
}
