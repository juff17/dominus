import { createHash, randomBytes } from 'node:crypto'
import type { Agent, Last } from '../agents/classify.ts'
import { isWatcher } from '../agents/board.ts'
import { type Proposal, readProposals } from '../agents/proposals.ts'
import type { AgentdState } from '../agents/tick.ts'
import { type Logger, errorMessage, warnOnce } from '../core/log.ts'
import type { Result, Tone } from '../services/result.ts'
import type { Opened } from '../services/approval-history.ts'
import { type AgentPr, checkoutRemotes, prsOfAgent, withOpened } from '../services/monitors/agent-prs.ts'
import { type Opener, reviewUrl } from '../services/monitors/families.ts'
import type { HostResult } from '../services/monitors/forge.ts'
import { NO_LINKS, type SessionLinks } from '../services/session-links.ts'
import { isOpeningPr } from '../services/monitors/opening.ts'
import { type PrsOf, type Snapshot, type TicketsOf, buildSnapshot } from '../services/snapshot.ts'
import type { Job } from '../core/jobs.ts'
import { type Reply, type Request, type Stream, flag, ok } from './http.ts'

export type ActionResult = { isOk: boolean; message: string; tone?: Tone; name?: string; jobId?: string; isHeld?: boolean }

export const actionBody = (r: Result): ActionResult => ({ isOk: r.isOk, tone: r.tone, message: r.message })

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


type OpenedBy = (session: string) => readonly Opened[]
type OpenersOf = (url: string) => readonly Opener[]
type LinksOf = (session: string) => SessionLinks
type ClosesWhenMerged = (a: Agent) => boolean | null
type LastSaid = (a: Agent) => Last | null
type ReviewedBy = (a: Agent) => readonly string[]

export type Context = {
  log: Logger
  agents: () => Agent[]
  agent: (id: string) => Agent | undefined
  state: () => AgentdState | null
  setState: (s: AgentdState | null) => void
  stepped: (at: number) => void
  steppedAt: () => number
  snapshot: (o?: { revs?: boolean }) => Snapshot
  prsOf: PrsOf
  listedPrsOf: PrsOf
  workPrsOf: (a: Agent) => AgentPr[]
  isOpeningPr: (a: Agent) => boolean
  prsFrom: (hosts: () => readonly HostResult[]) => void
  openedBy: OpenedBy
  openedFrom: (by: OpenedBy, openers?: OpenersOf) => void
  ticketsFrom: (of: TicketsOf) => void
  reviewedFrom: (by: ReviewedBy) => void
  linksFrom: (of: LinksOf) => void
  closesFrom: (of: ClosesWhenMerged) => void
  lastSaid: LastSaid
  lastSaidFrom: (of: LastSaid) => void
  resource: (path: string, version: () => unknown) => void
  job: (job: Job) => void
  jobs: () => readonly Job[]
  publish: () => void
  subscribe: (s: Stream) => () => void
  streams: () => number
  closeStreams: () => void
  hold: (s: Stream) => () => void
  agentClosed: (a: Agent) => void
  onAgentClosed: (fn: (a: Agent) => void) => void
  act: (req: Request, name: string, fields: Record<string, unknown>, work: () => Promise<ActionResult>) => Promise<Reply>
  settled: () => Promise<void>
}

export function createContext(log: Logger, readAll: () => Proposal[] = readProposals): Context {
  let state: AgentdState | null = null
  let steppedAt = Date.now()
  const streams = new Set<Stream>()
  const held = new Set<Stream>()
  const onClosed: ((a: Agent) => void)[] = []
  let last = ''
  const running = new Set<Promise<unknown>>()

  const agents = () => state?.agents ?? []
  const resources = new Map<string, () => unknown>()
  const jobs: Job[] = []
  const hash = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 12)
  const run = randomBytes(3).toString('hex')
  const revs = (): Record<string, string> =>
    Object.fromEntries(
      [...resources].map(([path, version]) => {
        let v = ''
        try {
          v = hash(JSON.stringify(version()) ?? '')
        } catch (err) {
          warnOnce(log, 'resource version unreadable', err, { path })
          v = `x${hash(errorMessage(err))}`
        }
        return [path, `${run}.${v}`]
      }),
    )
  const remotes = checkoutRemotes()
  let prHosts: () => readonly HostResult[] = () => []
  const prsOf: PrsOf = a => prsOfAgent(a, prHosts(), remotes)
  let openedBy: OpenedBy = () => []
  let openersOf: OpenersOf = () => []
  const listedPrsOf: PrsOf = a => withOpened(prsOf(a), openedBy(a.id).map(o => o.url), prHosts())
  let reviewedBy: ReviewedBy = () => []
  let linksOf: LinksOf = () => NO_LINKS
  let closesOf: ClosesWhenMerged = () => null
  let lastSaid: LastSaid = () => null
  const workPrsOf: Context['workPrsOf'] = a => withOpened(prsOfAgent(a, prHosts(), remotes, p => p.mine && !isWatcher(a)), [...openedBy(a.id).map(o => o.url), reviewUrl(a.prompt), ...reviewedBy(a)].filter(Boolean), prHosts())
  let ticketsOf: TicketsOf = () => ({})
  const snapshot = ({ revs: withRevs = true } = {}): Snapshot => buildSnapshot(state, readAll, steppedAt, withRevs ? revs : undefined, prsOf, listedPrsOf, ticketsOf, { openersOf: url => openersOf(url), linksOf: id => linksOf(id), closesOf: a => closesOf(a), prOf: url => withOpened([], [url], prHosts())[0] ?? null })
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
    prsOf,
    listedPrsOf,
    workPrsOf,
    isOpeningPr: a => isOpeningPr(a.id, readAll(), openedBy(a.id), prHosts()),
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
    prsFrom: hosts => {
      prHosts = hosts
    },
    openedBy: session => openedBy(session),
    openedFrom: (by, openers = () => []) => {
      openedBy = by
      openersOf = openers
    },
    ticketsFrom: of => {
      ticketsOf = of
    },
    reviewedFrom: by => {
      reviewedBy = by
    },
    linksFrom: of => {
      linksOf = of
    },
    closesFrom: of => {
      closesOf = of
    },
    lastSaid: a => lastSaid(a),
    lastSaidFrom: of => {
      lastSaid = of
    },
    resource: (path, version) => void resources.set(path, version),
    job: job => void jobs.push(job),
    jobs: () => jobs,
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
    agentClosed: a => {
      for (const fn of onClosed) fn(a)
    },
    onAgentClosed: fn => void onClosed.push(fn),
    act,
    settled: async () => {
      while (running.size) await Promise.all([...running])
    },
  }
}
