import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { call } from '../../../core/api.ts'
import { rec, records, str, writeAtomic } from '../../../core/json.ts'
import { type Logger, errorMessage, logger } from '../../../core/log.ts'
import { withdrawalsDir } from '../../../core/paths.ts'
import { StartedBy, ensureApi } from '../../../core/start.ts'
import type { SavedHandoff } from '../../../server/module.ts'
import type { Outcome, Withdrawal } from '../../approvals/public.ts'
import { type NoteFor, type NoteMore, noteId, writeNote } from '../../workspace/public.ts'

export class Unreachable extends Error {}

type Asked = { prUrl: string; branch: string; base: string; sha: string; until: string }
export type Desk = {
  outcomes: (pr: string, session: string) => Promise<Outcome[]>
  isRetryScheduled: (pr: string, session: string, isStarting: boolean) => Promise<boolean>
  told: (id: string, seen: string) => Promise<void>
  withdraw: (w: Withdrawal) => Promise<string[]>
  statusOf: (id: string) => Promise<string | null>
  ask: (asked: Asked, who: Pick<NoteFor, 'session' | 'pane'> & { tmux: string }) => Promise<string>
  handoffs: (url: string) => Promise<SavedHandoff[]>
  note: (title: string, message: string, to: NoteFor, more: NoteMore & { id: string }) => Promise<void>
}

type Sent = { method: string; path: string; body?: unknown; isStarting: boolean }

async function sent({ method, path, body, isStarting }: Sent): Promise<{ status: number; body: Record<string, unknown> }> {
  if (isStarting && !(await ensureApi(StartedBy.Agent))) throw new Unreachable('dominusd didn’t start')
  try {
    const r = await call(method, path, body)
    return { status: r.status, body: rec(r.body) }
  } catch (err) {
    throw new Unreachable(errorMessage(err))
  }
}

async function answered(asked: Sent): Promise<Record<string, unknown>> {
  const r = await sent(asked)
  if (r.status < 300) return r.body
  throw new Unreachable([str(r.body.title), str(r.body.detail)].filter(Boolean).join(': ') || `dominusd answered ${r.status}`)
}

const get = (path: string, isStarting = false) => answered({ method: 'GET', path, isStarting })
const post = (path: string, body: unknown) => answered({ method: 'POST', path, body, isStarting: true })
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

const outcomesOf = (pr: string, session: string, isStarting = false) => get(`/v1/watched/outcomes?${new URLSearchParams({ pr, session })}`, isStarting)

export const apiDesk: Desk = {
  isRetryScheduled: async (pr, session, isStarting) => (await outcomesOf(pr, session, isStarting)).isRetryScheduled === true,
  outcomes: async (pr, session) =>
    records((await outcomesOf(pr, session)).outcomes).map(o => ({
      id: str(o.id),
      seen: str(o.seen),
      text: str(o.text),
      ran: o.ran === true,
      ...(typeof o.follows === 'boolean' ? { follows: o.follows } : {}),
      ...(o.isUnreadable === true ? { isUnreadable: true } : {}),
    })),
  told: async (id, seen) => void (await post('/v1/watched/outcomes/told', { id, seen })),
  withdraw: async w => texts((await post('/v1/watched/withdraw', w)).gone),
  statusOf: async id => {
    const r = await sent({ method: 'GET', path: `/v1/proposals/${encodeURIComponent(id)}`, isStarting: true })
    if (r.status === 404) return null
    if (r.status !== 200) throw new Unreachable(`dominusd answered ${r.status}`)
    return str(r.body.status)
  },
  ask: async (asked, who) => str((await post('/v1/watched/follow', { ...asked, ...who })).id),
  handoffs: async url => records((await get(`/v1/watched/handoffs?${new URLSearchParams({ url })}`)).handoffs).map(h => ({ at: Number(h.at), session: str(h.session), isOpening: h.isOpening === true, text: str(h.text) })),
  note: async (title, message, to, more) => void (await post('/v1/watched/notes', { title, message, ...more, session: to.session, pane: to.pane, tmux: to.tmux ?? '', pid: to.pid })),
}

const log = logger('approval')
const leaving = new Map<Promise<void>, () => void>()

export function leaveNote(desk: Pick<Desk, 'note'>, title: string, message: string, from: Pick<Logger, 'info' | 'warn'> = log, more: NoteMore = {}): void {
  const to = { session: process.env.CLAUDE_CODE_SESSION_ID ?? '', pane: process.env.TMUX_PANE ?? '', pid: process.pid, tmux: process.env.TMUX ?? '' }
  const named = { ...more, id: noteId(process.pid) }
  const asFile = () => void writeNote(title, message, to, named)
  const left = desk
    .note(title, message, to, named)
    .catch((err: unknown) => {
      from.warn('note left as a file', { title, err: errorMessage(err) })
      asFile()
    })
    .then(() => from.info('note written', { title }))
    .catch((err: unknown) => from.warn('note failed', { title, err: errorMessage(err) }))
    .finally(() => leaving.delete(left))
  leaving.set(left, asFile)
}

export const notesLeft = async (): Promise<void> => void (await Promise.all(leaving.keys()))

export const leaveUnsent = (): void => {
  for (const asFile of leaving.values()) asFile()
  leaving.clear()
}

export type Tell = (o: Outcome) => void

export const TOLD = new Set<string>()
let isDown = false

export async function tellOutcomes(desk: Pick<Desk, 'outcomes' | 'told'>, pr: string, session: string, tell: Tell): Promise<Outcome[]> {
  let found: Outcome[]
  try {
    found = await desk.outcomes(pr, session)
    isDown = false
  } catch (err) {
    if (!(err instanceof Unreachable)) throw err
    if (!isDown) log.warn('outcomes not read', { id: pr, err: err.message })
    isDown = true
    return []
  }
  const now: Outcome[] = []
  for (const one of found) {
    const key = `${one.id} ${one.isUnreadable ? 'unreadable' : one.seen}`
    if (!TOLD.has(key)) {
      tell(one)
      TOLD.add(key)
      now.push(one)
    }
    if (one.isUnreadable) continue
    try {
      await desk.told(one.id, one.seen)
    } catch (err) {
      if (!(err instanceof Unreachable)) throw err
      log.warn('outcome not settled', { id: one.id, err: err.message })
    }
  }
  return now
}

export async function retryScheduled(desk: Pick<Desk, 'isRetryScheduled'>, pr: string, session: string, wasScheduled: boolean): Promise<boolean> {
  try {
    return await desk.isRetryScheduled(pr, session, wasScheduled)
  } catch (err) {
    if (!(err instanceof Unreachable)) throw err
    log[wasScheduled ? 'warn' : 'debug']('scheduled retry not looked up', { id: pr, err: err.message })
    return false
  }
}

function leaveWithdrawal(withdrawal: Withdrawal, from: Pick<Logger, 'warn' | 'error'>): void {
  const name = createHash('sha256').update(JSON.stringify(withdrawal)).digest('hex').slice(0, 16)
  const path = join(withdrawalsDir(), `${name}.json`)
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeAtomic(path, `${JSON.stringify({ at: Date.now(), withdrawal })}\n`)
    from.warn('withdrawal left as a file', { what: withdrawal.what, path })
  } catch (err) {
    from.error('proposals not withdrawn', { what: withdrawal.what, err })
  }
}

export async function withdrawn(desk: Pick<Desk, 'withdraw'>, w: Withdrawal, from: Pick<Logger, 'warn' | 'error'>): Promise<string[]> {
  let gone: string[] = []
  try {
    gone = await desk.withdraw(w)
  } catch (err) {
    if (!(err instanceof Unreachable)) throw err
    from.warn('withdrawal not answered', { what: w.what, err: err.message })
    if (w.what !== 'question') leaveWithdrawal(w, from)
  }
  return gone
}
