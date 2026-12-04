// What every part of dominusd's API shares: the agent watch's latest state,
// the snapshot every client draws from (services/snapshot.ts), the event streams it goes out on, and
// actions that run past their request (approve, start an agent) and report
// on the stream when they end.

import { randomBytes } from 'node:crypto'
import type { Agent } from '../agents/classify.ts'
import { type Proposal, readApprovals } from '../agents/proposals.ts'
import type { AgentdState } from '../agents/tick.ts'
import { type Logger, errorMessage } from '../core/log.ts'
import type { Result, Tone } from '../services/result.ts'
import { type Snapshot, buildSnapshot } from '../services/snapshot.ts'
import { type Reply, type Request, type Stream, ok } from './http.ts'

export type ActionResult = { isOk: boolean; message: string; tone?: Tone }

export const actionBody = (r: Result): ActionResult => ({ isOk: r.isOk, tone: r.tone, message: r.message })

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
  snapshot: () => Snapshot
  // Sends a fresh snapshot to every stream if anything in it changed.
  publish: () => void
  subscribe: (s: Stream) => () => void
  streams: () => number
  // Runs `work` past the request: 202 with its id now, its result on the
  // stream later; `?wait=true` answers with the result instead.
  act: (req: Request, name: string, fields: Record<string, unknown>, work: () => Promise<ActionResult>) => Promise<Reply>
  // Settles once every action started so far has ended, for tests and exit.
  settled: () => Promise<void>
}

export function createContext(log: Logger, readProposals: () => Proposal[] = readApprovals): Context {
  let state: AgentdState | null = null
  // From the start, so a watch that never steps shows as behind.
  let steppedAt = Date.now()
  const streams = new Set<Stream>()
  let last = ''
  const running = new Set<Promise<unknown>>()

  const agents = () => state?.agents ?? []
  const snapshot = (): Snapshot => buildSnapshot(state, readProposals, steppedAt)
  const publish = () => {
    if (!streams.size) return
    const snap = snapshot()
    const key = JSON.stringify({ ...snap, stale: snap.stale ? 'stale' : '' })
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
    log.debug('action started', { id: actionId, action: name, ...fields })
    const done = work()
      .catch((err: unknown): ActionResult => {
        log.error('action failed', { id: actionId, action: name, err })
        return { isOk: false, message: errorMessage(err) }
      })
      .then(result => {
        log.info('action ran', { id: actionId, action: name, ok: result.isOk, ms: Math.round(performance.now() - started), ...fields })
        broadcast('actionResult', { actionId, result })
        publish()
        return result
      })
    running.add(done)
    void done.finally(() => running.delete(done))
    if (req.query.get('wait') === 'true') return ok(await done)
    return ok({ actionId }, 202)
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
    publish,
    subscribe: s => {
      streams.add(s)
      s.send('snapshot', snapshot())
      return () => streams.delete(s)
    },
    streams: () => streams.size,
    act,
    settled: async () => {
      while (running.size) await Promise.all([...running])
    },
  }
}
