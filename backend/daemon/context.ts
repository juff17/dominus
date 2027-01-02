import { randomBytes } from 'node:crypto'
import type { AgentdState } from '../agents/tick.ts'
import { type ChangeMessage, type Cut, type Stamp, changeBetween, cut } from '../core/changes.ts'
import { str } from '../core/json.ts'
import { type Logger, errorMessage, warnOnce } from '../core/log.ts'
import type { ActionResult, Context } from '../server/context.ts'
import type { Api } from '../server/endpoint.ts'
import { type Stream, ok } from '../server/http.ts'
import type { Events, Listeners, Module } from '../server/module.ts'
import { oldRevs } from './old/revs.ts'
import type { Snapshot } from './snapshot.ts'
import { staleReads } from './stale-reads.ts'

type Shown = { state: AgentdState | null; steppedAt: number }

type HubWorld = {
  log: Logger
  apis: readonly Api[]
  modules: () => readonly Module[]
  snapshot: (shown: Shown) => Snapshot
  sendsChanges: () => boolean
  isEnding?: () => boolean
}

type WholeState = Snapshot & Stamp & { revs: Record<string, string> }

type UnderWay = { action: string; id: string }

export type Hub = Context & {
  setState: (s: AgentdState | null) => void
  stepped: (at: number) => void
  snapshot: () => Snapshot
  whole: () => WholeState
  subscribe: (s: Stream, o?: { takesChanges: boolean }) => () => void
  streams: () => number
  closeStreams: () => void
  settled: () => Promise<void>
  isBusy: () => boolean
  underWay: () => UnderWay[]
  onIdle: (fn: () => void) => void
}

type Shot = Stamp & { state: Snapshot; parts: Cut }

const EMPTY = cut({})

export function createHub({ log, apis, modules, snapshot: build, sendsChanges, isEnding = () => false }: HubWorld): Hub {
  let state: AgentdState | null = null
  let steppedAt = Date.now()
  let last: Shot | null = null
  const old = new Set<Stream>()
  const streams = new Set<Stream>()
  const held = new Set<Stream>()
  const running = new Map<Promise<unknown>, UnderWay>()
  let tellIdle: () => void = () => {}
  const run = randomBytes(6).toString('hex')
  const stale = staleReads({ apis, resources: () => modules().flatMap(m => m.resources), log })

  const agents = () => state?.agents ?? []
  const snapshot = (): Snapshot => build({ state, steppedAt })
  const revs = () => oldRevs(run, stale.versionOf)

  const step = (): { shot: Shot; message: ChangeMessage | null } => {
    const now = snapshot()
    const parts = cut(now)
    const change = changeBetween(last?.parts ?? EMPTY, parts)
    const reads = stale.look()
    if (last && !change && !reads.length) return { shot: last, message: null }
    last = { run, seq: (last?.seq ?? 0) + 1, state: now, parts }
    return { shot: last, message: { run, seq: last.seq, lists: change?.lists ?? {}, rest: change?.rest ?? {}, reads } }
  }

  const tellNew = (shot: Shot, message: ChangeMessage) => {
    if (!streams.size) return
    const [event, data] = sendsChanges() ? ['changes', message] : ['snapshot', { ...shot.state, run, seq: shot.seq, reads: message.reads }]
    for (const s of streams) s.send(event as string, data)
  }

  const tell = (shot: Shot, message: ChangeMessage) => {
    tellNew(shot, message)
    if (old.size) {
      const data = { ...shot.state, revs: revs() }
      for (const s of old) s.send('snapshot', data)
    }
  }

  const current = (): Shot => {
    const { shot, message } = step()
    if (message) tell(shot, message)
    return shot
  }

  const publish = () => {
    if (!streams.size && !old.size) return
    try {
      current()
    } catch (err) {
      warnOnce(log, 'snapshot failed', err)
    }
  }
  const broadcast = (event: string, data: unknown) => {
    for (const s of [...streams, ...old]) s.send(event, data)
  }

  function hear<E extends keyof Events>(l: Listeners, event: E, what: Events[E]): void {
    try {
      l[event]?.(what)
    } catch (err) {
      log.warn('event not handled', { event, id: what.id, err })
    }
  }

  const act: Context['act'] = async (asked, name, fields, work) => {
    const actionId = `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
    const started = performance.now()
    log.debug('action started', { actionId, action: name, ...fields })
    const done = work()
      .catch((err: unknown): ActionResult => {
        log.error('action failed', { actionId, action: name, ...fields, err })
        return { isOk: false, message: errorMessage(err) }
      })
      .then(result => {
        log.info('action ran', { actionId, action: name, ok: result.isOk, ms: Math.round(performance.now() - started), ...fields })
        broadcast('actionResult', { actionId, result })
        publish()
        return result
      })
    running.set(done, { action: name, id: str(fields.id) })
    void done.finally(() => {
      running.delete(done)
      if (!running.size) tellIdle()
    })
    if (asked.isWaiting) return ok(await done)
    return { ...ok({ actionId }, 202), outcome: done }
  }

  return {
    log,
    agents,
    agent: id => agents().find(a => a.id === id),
    state: () => state,
    setState: s => {
      state = s
      publish()
    },
    stepped: at => {
      steppedAt = at
    },
    snapshot,
    whole: () => {
      const { state: now, seq } = current()
      return { ...now, run, seq, revs: revs() }
    },
    publish,
    changed: stale.touch,
    sendsChanges,
    isEnding,
    outdated: (topic, id) => {
      const reads = stale.readsOf(topic, id)
      if (!last || !reads.length || !sendsChanges()) return
      last = { ...last, seq: last.seq + 1 }
      tellNew(last, { run, seq: last.seq, lists: {}, rest: {}, reads })
    },
    subscribe: (s, { takesChanges } = { takesChanges: false }) => {
      const group = takesChanges ? streams : old
      try {
        const { state: now, seq } = current()
        s.send('snapshot', takesChanges ? { ...now, run, seq } : { ...now, revs: revs() })
      } catch (err) {
        warnOnce(log, 'snapshot failed', err)
      }
      group.add(s)
      return () => group.delete(s)
    },
    streams: () => streams.size + old.size + held.size,
    closeStreams: () => {
      for (const s of [...streams, ...old, ...held]) s.close()
    },
    hold: s => {
      held.add(s)
      return () => void held.delete(s)
    },
    act,
    tell: (event, what) => {
      for (const l of modules().flatMap(m => m.on)) hear(l, event, what)
    },
    settled: async () => {
      while (running.size) await Promise.all(running.keys())
    },
    isBusy: () => running.size > 0,
    underWay: () => [...running.values()],
    onIdle: fn => {
      tellIdle = fn
    },
  }
}
