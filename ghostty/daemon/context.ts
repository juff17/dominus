// What every part of dominusd's API shares: the latest agentd state, the
// snapshot every client draws from, the event streams it goes out on, and
// actions that run past their request (approve, start an agent) and report
// on the stream when they end.

import { randomBytes } from 'node:crypto'
import type { Agent } from '../agents/classify.ts'
import { counts, monitorsOf, watches } from '../agents/board.ts'
import { type Proposal, editable, readApprovals } from '../agents/proposals.ts'
import type { AgentdState } from '../agents/tick.ts'
import { type Logger, errorMessage } from '../core/log.ts'
import { staleness } from '../services/inbox/inbox.ts'
import { type Note, readNotes } from '../services/inbox/items.ts'
import { sessionOf } from '../services/inbox/approvals.ts'
import { canAlways } from '../services/proposals.ts'
import { type Reply, type Request, type Stream, ok } from './http.ts'

export type ApiAgent = Agent & { isWatcher: boolean; isStopped: boolean }

export type ProposalSummary = {
  id: string
  kind: string
  status: Proposal['status']
  at: number
  title: string
  agentId: string | null
  isRunning: boolean
  isEditable: boolean
  canAlways: boolean
  result: { isOk: boolean; message: string; at: number } | null
}

export type Snapshot = {
  at: number
  agents: ApiAgent[]
  counts: { needs: number; working: number; done: number; idle: number; watching: number; monitors: number; proposals: number; notes: number }
  proposals: ProposalSummary[]
  notes: Note[]
  stale: string
}

export type ActionResult = { isOk: boolean; message: string }

// A popup's footer note as a result: a warning or a failure is not a
// success; done, under way, or plain news is.
export const noteResult = (n: { text: string; tone: string }): ActionResult => ({ isOk: n.tone !== 'bad' && n.tone !== 'warn', message: n.text })

export type Context = {
  log: Logger
  agents: () => Agent[]
  agent: (id: string) => Agent | undefined
  // The agent watch's latest state, as it wrote it to state.json.
  state: () => AgentdState | null
  setState: (s: AgentdState | null) => void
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

export function summary(p: Proposal & { running?: unknown; result?: { ok?: boolean; message?: string; at?: number } }, agents: readonly Agent[]): ProposalSummary {
  return {
    id: p.id,
    kind: p.kind,
    status: p.status,
    at: p.at ?? 0,
    title: p.title ?? p.kind,
    agentId: sessionOf(p, agents)?.id ?? null,
    isRunning: Boolean(p.running),
    isEditable: editable(p),
    canAlways: canAlways(p),
    result: p.result ? { isOk: Boolean(p.result.ok), message: String(p.result.message ?? ''), at: Number(p.result.at ?? 0) } : null,
  }
}

export const apiAgent = (a: Agent): ApiAgent => ({ ...a, isWatcher: watches(a), isStopped: Boolean(a.stopped) })

export function createContext(log: Logger, readProposals: () => Proposal[] = readApprovals): Context {
  let state: AgentdState | null = null
  const streams = new Set<Stream>()
  let last = ''
  const running = new Set<Promise<unknown>>()

  const agents = () => state?.agents ?? []
  const snapshot = (): Snapshot => {
    const list = agents()
    const props = readProposals()
      .map(p => summary(p, list))
      .sort((a, b) => b.at - a.at)
    const notes = readNotes()
    const c = counts(list)
    return {
      at: state?.at ?? 0,
      agents: list.map(apiAgent),
      counts: { ...c, monitors: monitorsOf(list).length, proposals: props.length, notes: notes.length },
      proposals: props,
      notes,
      stale: staleness(),
    }
  }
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
