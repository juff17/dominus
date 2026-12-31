import { createHash, randomBytes } from 'node:crypto'
import type { AgentdState } from '../agents/tick.ts'
import { type Logger, errorMessage, warnOnce } from '../core/log.ts'
import type { ActionResult, Context } from '../server/context.ts'
import { type Stream, flag, ok } from '../server/http.ts'
import type { Events, Listeners, Module } from '../server/module.ts'
import type { Snapshot } from '../services/snapshot.ts'

type Shown = { state: AgentdState | null; steppedAt: number; revs: () => Record<string, string> }

type HubWorld = {
  log: Logger
  modules: () => readonly Module[]
  snapshot: (shown: Shown) => Snapshot
}

export type Hub = Context & {
  setState: (s: AgentdState | null) => void
  stepped: (at: number) => void
  snapshot: (o?: { revs?: boolean }) => Snapshot
  subscribe: (s: Stream) => () => void
  streams: () => number
  closeStreams: () => void
  settled: () => Promise<void>
}

const hash = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 12)

export function createHub({ log, modules, snapshot: build }: HubWorld): Hub {
  let state: AgentdState | null = null
  let steppedAt = Date.now()
  let last = ''
  const streams = new Set<Stream>()
  const held = new Set<Stream>()
  const running = new Set<Promise<unknown>>()
  const run = randomBytes(3).toString('hex')

  const agents = () => state?.agents ?? []
  const revOf = (path: string, version: () => unknown): string => {
    try {
      return `${run}.${hash(JSON.stringify(version()) ?? '')}`
    } catch (err) {
      warnOnce(log, 'resource version unreadable', err, { path })
      return `${run}.x${hash(errorMessage(err))}`
    }
  }
  const revs = (): Record<string, string> => Object.fromEntries(modules().flatMap(m => m.resources.map(r => [r.path, revOf(r.path, r.version)])))
  const snapshot = ({ revs: withRevs = true } = {}): Snapshot => build({ state, steppedAt, revs: withRevs ? revs : () => ({}) })

  const publish = () => {
    if (!streams.size) return
    let snap: Snapshot
    try {
      snap = snapshot()
    } catch (err) {
      warnOnce(log, 'snapshot failed', err)
      return
    }
    const key = JSON.stringify(snap)
    if (key === last) return
    last = key
    for (const s of streams) s.send('snapshot', snap)
  }
  const broadcast = (event: string, data: unknown) => {
    for (const s of streams) s.send(event, data)
  }

  function hear<E extends keyof Events>(l: Listeners, event: E, what: Events[E]): void {
    try {
      l[event]?.(what)
    } catch (err) {
      log.warn('event not handled', { event, id: what.id, err })
    }
  }

  const act: Context['act'] = async (req, name, fields, work) => {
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
    running.add(done)
    void done.finally(() => running.delete(done))
    if (flag(req.query, 'wait')) return ok(await done)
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
    publish,
    subscribe: s => {
      streams.add(s)
      last = ''
      try {
        s.send('snapshot', snapshot())
      } catch (err) {
        warnOnce(log, 'snapshot failed', err)
      }
      return () => streams.delete(s)
    },
    streams: () => streams.size + held.size,
    closeStreams: () => {
      for (const s of [...streams, ...held]) s.close()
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
      while (running.size) await Promise.all([...running])
    },
  }
}
