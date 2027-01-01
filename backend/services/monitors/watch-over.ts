import { type Agent, AgentState, MonitorState } from '../../agents/classify.ts'
import { rec } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { own } from '../../core/own.ts'
import { readStateFile, writeStateFile } from '../../core/state-file.ts'
import { steadyClock } from '../../core/steady.ts'
import { Closable } from '../../agents/control.ts'
import { idsOf } from '../../agents/owner.ts'
import type { Result } from '../../core/result.ts'
import { MonitorKind, kindOf, monitorUrl, pipeTargetOf, promptPrUrl } from './rows.ts'
import { WatchEnd } from './watch-end.ts'

export const IDLE_MS = 5 * 60_000
const AGAIN_MS = 10 * 60_000
const JUST_FOUND_MS = 1000
export const POLLS_ON_MS = 30 * 60_000
const KEEP_MS = 30 * 24 * 3600_000

const LAST_TAGS: Partial<Record<MonitorKind, ReadonlySet<string>>> = {
  [MonitorKind.Pr]: new Set(['merged', 'closed', 'done']),
  [MonitorKind.Pipe]: new Set(['pipeline', 'superseded', 'stopped']),
}
const PASSED = /^\[pipeline\] (?:passed|skipped|canceled)(?!\S)/
const FAILED = /\bfailed\b/

type Watcher = Pick<Agent, 'prompt' | 'watcher' | 'monitors' | 'lastWatch' | 'coder'>

const isWatching = (a: Pick<Agent, 'monitors' | 'coder'>): boolean => !a.coder && a.monitors.some(m => m.state !== MonitorState.Ended && m.state !== MonitorState.Stale)

export function watchEnd(a: Watcher): WatchEnd | null {
  const last = a.lastWatch
  if (!a.watcher || isWatching(a) || !last?.event) return null
  const { tag, line } = last.event
  if (!own(LAST_TAGS, kindOf({ ...last, agent: a }))?.has(tag)) return null
  const hasFailed = tag === 'stopped' || (tag === 'pipeline' && !PASSED.test(line)) || (tag === 'done' && FAILED.test(line))
  return hasFailed ? WatchEnd.Failed : WatchEnd.Fine
}

const targetOf = (a: Watcher): string => pipeTargetOf(a.prompt, a.lastWatch?.command) || (a.lastWatch && monitorUrl({ ...a.lastWatch, agent: a })) || promptPrUrl(a.prompt)

const parseClosed = (v: unknown): [string, number][] => Object.entries(rec(rec(v).closed)).filter((e): e is [string, number] => typeof e[1] === 'number')

export type WatchOverWorld = {
  agents: () => readonly Agent[]
  hasProposal: (a: Agent) => boolean
  isWatched: (target: string) => boolean
  targetEnd: (target: string) => Promise<WatchEnd | null>
  closable: (a: Agent) => Closable
  close: (a: Agent) => Promise<Result>
  file: string
  now: () => number
  log: Pick<Logger, 'info' | 'warn' | 'error'>
}

type Over = { end: WatchEnd; foundAt?: number }

export function closeOverWatches(w: WatchOverWorld): () => Promise<void> {
  const closed = new Map(readStateFile({ file: w.file, parse: parseClosed, log: w.log, unreadable: 'closed monitors file unreadable' }))
  const passed = steadyClock(w.now)
  const readAt = new Map<string, number>()
  const notBefore = new Map<string, number>()
  const found = new Map<string, Over>()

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
    else if (!readAt.has(a.id)) readAt.set(a.id, passed())
    if (!isWatching(a)) return
    notBefore.delete(a.id)
    found.delete(a.id)
    const was = idsOf(a).filter(id => closed.has(id))
    for (const id of was) closed.delete(id)
    if (was.length) save()
  }

  const isClear = (a: Agent): boolean =>
    Boolean(a.watcher && a.jobId) && !a.stopped && !a.pane && !isWatching(a) && !idsOf(a).some(id => closed.has(id)) && passed() >= (notBefore.get(a.id) ?? 0) && w.closable(a) === Closable.Yes && !w.hasProposal(a)

  async function ask(a: Agent): Promise<WatchEnd | null> {
    const target = targetOf(a)
    return target && !w.isWatched(target) ? w.targetEnd(target) : null
  }

  async function overOf(a: Agent): Promise<Over | null> {
    const told = watchEnd(a)
    if (told) return { end: told }
    const had = found.get(a.id)
    if (had) return had
    const end = await ask(a)
    if (!end) return null
    const over = { end, foundAt: passed() }
    found.set(a.id, over)
    return over
  }

  async function isStillOver(a: Agent, { end, foundAt }: Over): Promise<boolean> {
    if (foundAt === undefined || passed() - foundAt < JUST_FOUND_MS) return true
    const now = await ask(a)
    if (now === end) return true
    if (now) found.set(a.id, { end: now, foundAt: passed() })
    else {
      found.delete(a.id)
      notBefore.set(a.id, passed() + AGAIN_MS)
    }
    return false
  }

  const isDue = (a: Agent, { end, foundAt }: Over): boolean => {
    const now = passed()
    if (end === WatchEnd.Failed) return now - Math.max(readAt.get(a.id) ?? now, foundAt ?? 0) >= IDLE_MS
    if (a.coder && foundAt !== undefined && now - foundAt >= POLLS_ON_MS) return true
    return w.now() - Math.max(a.stateSince, a.lastWatch?.endedAt ?? 0) >= IDLE_MS
  }

  async function settle(a: Agent): Promise<void> {
    try {
      const over = await overOf(a)
      if (!over) notBefore.set(a.id, passed() + AGAIN_MS)
      if (!over || !isDue(a, over) || !(await isStillOver(a, over))) return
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
    notBefore.set(a.id, passed() + AGAIN_MS)
  }

  return async () => {
    const agents = w.agents()
    const here = new Set(agents.map(a => a.id))
    for (const seen of [readAt, notBefore, found]) for (const id of seen.keys()) if (!here.has(id)) seen.delete(id)
    for (const a of agents) track(a)
    await Promise.all(agents.filter(isClear).map(settle))
  }
}
