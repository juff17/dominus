// What every part of dominusd's API shares: the agent watch's latest state,
// the snapshot every client draws from (services/snapshot.ts), the event streams it goes out on, and
// actions that run past their request (approve, start an agent) and report
// on the stream when they end.

import { createHash, randomBytes } from 'node:crypto'
import type { Agent } from '../agents/classify.ts'
import { type Proposal, readProposals } from '../agents/proposals.ts'
import type { AgentdState } from '../agents/tick.ts'
import { type Logger, errorMessage, warnOnce } from '../core/log.ts'
import type { Result, Tone } from '../services/result.ts'
import { type Snapshot, buildSnapshot } from '../services/snapshot.ts'
import { type Reply, type Request, type Stream, ok } from './http.ts'

// `name` is what a start named the agent it started, its card's title once
// the watch lists it: how a client finds the agent it asked for.
export type ActionResult = { isOk: boolean; message: string; tone?: Tone; name?: string; jobId?: string }

export const actionBody = (r: Result): ActionResult => ({ isOk: r.isOk, tone: r.tone, message: r.message })

// A version of the part of the agents a view shows (`pick`), worked out once
// per state the watch hands on: a resource versioned by the state's time
// would move on every agent's every tool call.
export function agentsPart(ctx: Pick<Context, 'state'>, pick: (a: Agent) => unknown): () => string {
  let was: AgentdState | null | undefined
  let key = ''
  return () => {
    const st = ctx.state()
    if (st === was) return key
    was = st
    key = createHash('sha1').update(JSON.stringify((st?.agents ?? []).map(pick))).digest('hex').slice(0, 16)
    return key
  }
}

// A popup's footer note as a result: a warning or a failure is not a
// success; done, under way, or plain news is.
const NOTE_TONES: Record<string, Tone> = { ok: 'ok', warn: 'warn', bad: 'bad' }
export const noteResult = (n: { text: string; tone: string }): ActionResult => ({ isOk: n.tone !== 'bad' && n.tone !== 'warn', tone: NOTE_TONES[n.tone] ?? 'info', message: n.text })

export type Context = {
  log: Logger
  agents: () => Agent[]
  agent: (id: string) => Agent | undefined
  // The agent watch's latest state.
  state: () => AgentdState | null
  setState: (s: AgentdState | null) => void
  // When the watch last finished a step, changed or not: how the snapshot
  // tells a watch that's behind from one with nothing new.
  stepped: (at: number) => void
  steppedAt: () => number
  // `revs: false` for a route that sends one part of it: the versions are
  // only for the stream and GET /v1/snapshot.
  snapshot: (o?: { revs?: boolean }) => Snapshot
  // Names a resource clients fetch on their own (todos, PRs, a ticket
  // board) by its path, and how to tell it changed: its version, any value,
  // goes in the snapshot's revs, so every client knows when to fetch it
  // again, whoever changed it and however (another client, a script, a
  // timer here).
  resource: (path: string, version: () => unknown) => void
  // Sends a fresh snapshot to every stream if anything in it changed.
  publish: () => void
  subscribe: (s: Stream) => () => void
  streams: () => number
  // Ends every event stream, for a planned stop.
  closeStreams: () => void
  // Runs `work` past the request: 202 with its id now, its result on the
  // stream later; `?wait=true` answers with the result instead.
  act: (req: Request, name: string, fields: Record<string, unknown>, work: () => Promise<ActionResult>) => Promise<Reply>
  // Settles once every action started so far has ended, for tests and exit.
  settled: () => Promise<void>
}

// `readAll` is every proposal on file, hand-backs included.
export function createContext(log: Logger, readAll: () => Proposal[] = readProposals): Context {
  let state: AgentdState | null = null
  // From the start, so a watch that never steps shows as behind.
  let steppedAt = Date.now()
  const streams = new Set<Stream>()
  let last = ''
  const running = new Set<Promise<unknown>>()

  const agents = () => state?.agents ?? []
  const resources = new Map<string, () => unknown>()
  const hash = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 12)
  // Unique to this run, so a version counted from scratch after a restart
  // never matches one a client kept from before it.
  const run = randomBytes(3).toString('hex')
  const revs = (): Record<string, string> =>
    Object.fromEntries(
      [...resources].map(([path, version]) => {
        let v = ''
        try {
          v = hash(JSON.stringify(version()) ?? '')
        } catch (err) {
          // Unknown, it reads as changed when it starts failing and when it
          // stops, so a client fetches again then (and is told why), but not
          // every second while it keeps failing.
          warnOnce(log, 'resource version unreadable', err, { path })
          v = `x${hash(errorMessage(err))}`
        }
        return [path, `${run}.${v}`]
      }),
    )
  const snapshot = ({ revs: withRevs = true } = {}): Snapshot => buildSnapshot(state, readAll, steppedAt, withRevs ? revs : undefined)
  const publish = () => {
    if (!streams.size) return
    let snap: Snapshot
    try {
      snap = snapshot()
    } catch (err) {
      // Called every second and from callbacks: thrown, it would end dominusd.
      warnOnce(log, 'snapshot failed', err)
      return
    }
    // Whole, stale text and all: "behind 12 s" must not stay at 11.
    const key = JSON.stringify(snap)
    if (key === last) return
    last = key
    for (const s of streams) s.send('snapshot', snap)
  }
  const broadcast = (event: string, data: unknown) => {
    for (const s of streams) s.send(event, data)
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
    if (req.query.get('wait') === 'true') return ok(await done)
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
    steppedAt: () => steppedAt,
    snapshot,
    resource: (path, version) => void resources.set(path, version),
    publish,
    subscribe: s => {
      streams.add(s)
      // This stream has another snapshot than the rest last had: the next
      // publish goes out whatever it holds, so none stays on an old one.
      last = ''
      try {
        s.send('snapshot', snapshot())
      } catch (err) {
        warnOnce(log, 'snapshot failed', err)
      }
      return () => streams.delete(s)
    },
    streams: () => streams.size,
    closeStreams: () => {
      for (const s of [...streams]) s.close()
    },
    act,
    settled: async () => {
      while (running.size) await Promise.all([...running])
    },
  }
}
