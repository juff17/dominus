import { type Agent, AgentState } from '../../agents/classify.ts'
import type { Job } from '../../agents/stopped.ts'
import { CARRY_ON } from '../../core/prompts/carry-on.ts'
import { isRecord, num, rec } from '../../core/json.ts'
import { type Logger, errorMessage, warnOnce } from '../../core/log.ts'
import { pool } from '../../core/proc.ts'
import { readStateFile, writeStateFile } from '../../core/state-file.ts'
import { steadyClock } from '../../core/steady.ts'
import { t } from '../../core/text.ts'
import { Nudged } from '../../agents/nudge.ts'

export const SETTLE_MS = 5_000
export const RESTED_MS = 10_000
export const DEAD_MS = 30_000
const ONLINE_EVERY_MS = 5_000
export const FRESH_MS = 10 * 60_000
export const WAITS_MS = [0, 15_000, 30_000, 60_000, 2 * 60_000]
const AT_ONCE = 2

type Tried = { tries: number; at: number }
type Watched = Pick<Agent, 'id' | 'jobId' | 'cwd' | 'title' | 'pane' | 'state' | 'stopped' | 'cut' | 'coder' | 'isStarting'>
type Listed = Pick<Job, 'id' | 'sessionId' | 'cwd' | 'name' | 'live' | 'state'>

export type CarryOnWorld = {
  agents: () => readonly Watched[] | null
  jobs: () => readonly Listed[] | null
  isOn: () => boolean
  isOnline: () => Promise<boolean>
  wasCut: (session: { sessionId: string; cwd: string }) => boolean
  nudge: (a: Watched, prompt: string) => Promise<Nudged>
  restart: (jobId: string, cwd: string) => Promise<{ ok: boolean; err: string }>
  note: (title: string, message: string, session: string) => void
  file: string
  now: () => number
  log: Logger
}

export type CarryOn = {
  look: () => void
  act: () => Promise<void>
  isWaiting: (id: string) => boolean
  isPending: () => boolean
  closed: (id: string) => void
}

const PLAIN_ID = /^\w[\w-]*$/

const parse = (v: unknown): Map<string, Tried> =>
  new Map(Object.entries(rec(rec(v).sessions)).flatMap(([id, s]) => (PLAIN_ID.test(id) && isRecord(s) ? [[id, { tries: num(s.tries), at: num(s.at) }] as const] : [])))

export function carryOn(w: CarryOnWorld): CarryOn {
  const inWork = readStateFile({ file: w.file, parse, log: w.log, unreadable: 'sessions in work unreadable' })
  const passed = steadyClock(w.now)
  const restedSince = new Map<string, number>()
  const cutSince = new Map<string, number>()
  const deadSince = new Map<string, number>()
  const busyUntil = new Map<string, number>()
  let written = JSON.stringify([...inWork])
  let lookedAt = Number.NEGATIVE_INFINITY
  let wasOnline = true

  function save(): void {
    const text = JSON.stringify([...inWork])
    if (text === written) return
    try {
      writeStateFile(w.file, { sessions: Object.fromEntries(inWork) })
      written = text
    } catch (err) {
      warnOnce(w.log, 'sessions in work not written', err, { path: w.file })
    }
  }

  function settle(id: string): void {
    for (const m of [restedSince, cutSince, deadSince, busyUntil]) m.delete(id)
  }

  function forget(id: string): void {
    inWork.delete(id)
    settle(id)
  }

  const first = (m: Map<string, number>, id: string, now: number): number => {
    const at = m.get(id) ?? now
    m.set(id, at)
    return at
  }

  function trackLive(a: Watched, now: number): void {
    if (a.state === AgentState.Working || a.state === AgentState.Needs) {
      if (!a.isStarting && !inWork.has(a.id) && PLAIN_ID.test(a.id)) inWork.set(a.id, { tries: 0, at: 0 })
      settle(a.id)
      return
    }
    if (!inWork.has(a.id)) return
    deadSince.delete(a.id)
    if (a.cut) {
      restedSince.delete(a.id)
      first(cutSince, a.id, now)
      return
    }
    cutSince.delete(a.id)
    if (now - first(restedSince, a.id, now) >= RESTED_MS) forget(a.id)
  }

  function trackGone(id: string, job: Listed | undefined, now: number): void {
    cutSince.delete(id)
    restedSince.delete(id)
    if (job?.live) return
    if (job?.state === 'stopped') {
      forget(id)
      return
    }
    if (job && job.state !== 'done') return
    if (now - first(deadSince, id, now) < DEAD_MS) return
    if (!job || !w.wasCut(job)) forget(id)
  }

  function track(agents: readonly Watched[], jobs: ReadonlyMap<string, Listed> | null, now: number): void {
    const here = new Set(agents.map(a => a.id))
    for (const a of agents)
      if (a.stopped) settle(a.id)
      else trackLive(a, now)
    if (!jobs) return
    for (const id of [...inWork.keys()]) if (!here.has(id)) trackGone(id, jobs.get(id), now)
  }

  const triesOf = (id: string): Tried => {
    const last = inWork.get(id) ?? { tries: 0, at: 0 }
    const since = cutSince.get(id)
    return since !== undefined && w.now() - (passed() - since) > last.at + FRESH_MS ? { tries: 0, at: 0 } : last
  }

  function isDue(id: string, now: number): boolean {
    const { tries, at } = triesOf(id)
    const waited = w.now() - at
    return (waited < 0 || waited >= (WAITS_MS[tries] ?? 0)) && now >= (busyUntil.get(id) ?? 0)
  }

  function failedTry(id: string, title: string, tries: number, err: string): void {
    if (tries < WAITS_MS.length) {
      w.log.warn('agent not carried on', { id, tries, err })
      return
    }
    w.log.error('agent not carried on', { id, tries, err })
    forget(id)
    w.note(title, t('hub.notes.notCarriedOn', { err }), id)
  }

  async function tell(a: Watched): Promise<void> {
    if (!w.isOn() || !inWork.has(a.id) || !cutSince.has(a.id)) return
    const last = triesOf(a.id)
    if (last.tries >= WAITS_MS.length) return failedTry(a.id, a.title, last.tries, t('hub.notes.keptStopping'))
    const tries = last.tries + 1
    const started = w.now()
    inWork.set(a.id, { tries, at: started })
    save()
    const r = await w.nudge(a, CARRY_ON).catch((err: unknown) => ({ how: Nudged.Failed, err: errorMessage(err) }))
    if (r.how === Nudged.Sent) {
      w.log.info('agent carried on', { id: a.id, job: a.jobId, tries, ms: w.now() - started })
      return
    }
    if (!inWork.has(a.id)) return
    if (r.how === Nudged.Busy) {
      inWork.set(a.id, last)
      busyUntil.set(a.id, passed() + RESTED_MS)
      w.log.debug('agent has a draft', { id: a.id })
      return
    }
    if (r.how === Nudged.NoWay) {
      w.log.info('agent out of reach', { id: a.id })
      forget(a.id)
      return
    }
    failedTry(a.id, a.title, tries, r.err)
  }

  async function reopen(job: Listed): Promise<void> {
    const id = job.sessionId
    if (!w.isOn() || !inWork.has(id) || !deadSince.has(id)) return
    const started = w.now()
    deadSince.set(id, passed())
    const r = await w.restart(job.id, job.cwd).catch((err: unknown) => ({ ok: false, err: errorMessage(err) }))
    if (r.ok) {
      w.log.info('cut agent restarted', { id, job: job.id, ms: w.now() - started })
      return
    }
    if (!inWork.has(id)) return
    const tries = triesOf(id).tries + 1
    inWork.set(id, { tries, at: started })
    failedTry(id, job.name, tries, r.err)
  }

  const jobsBySession = (): Map<string, Listed> | null => {
    const listed = w.jobs()
    return listed && new Map(listed.map(j => [j.sessionId, j]))
  }

  async function act(): Promise<void> {
    const agents = w.agents()
    if (!agents || !w.isOn()) return
    const jobs = jobsBySession()
    const now = passed()
    const cut = agents.filter(a => !a.stopped && now - (cutSince.get(a.id) ?? now) >= SETTLE_MS && isDue(a.id, now))
    const dead = [...deadSince].flatMap(([id, at]) => {
      const job = jobs?.get(id)
      return job && now - at >= DEAD_MS && isDue(id, now) ? [job] : []
    })
    if ((!cut.length && !dead.length) || now - lookedAt < ONLINE_EVERY_MS) return
    lookedAt = now
    const isOnline = await w.isOnline()
    if (isOnline !== wasOnline) w.log.info(isOnline ? 'connection back' : 'connection gone', { agents: cut.length + dead.length })
    wasOnline = isOnline
    if (!isOnline) return
    await pool([...dead.map(j => () => reopen(j)), ...cut.map(a => () => tell(a))], AT_ONCE, run => run())
    save()
  }

  function look(): void {
    const agents = w.agents()
    if (!agents) return
    track(agents, jobsBySession(), passed())
    save()
  }

  return {
    look,
    act,
    isWaiting: id => w.isOn() && (cutSince.has(id) || deadSince.has(id)),
    isPending: () => w.isOn() && (cutSince.size > 0 || deadSince.size > 0),
    closed: forget,
  }
}
