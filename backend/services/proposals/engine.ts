// Proposals made and settled by dominusd itself, every kind: what an agent
// asks through POST /v1/proposals, and what approving one runs. The kinds
// (kinds.ts) gather and send; this is what they share: the store, one
// approval at a time, the deadline, the policy (Settings > Approvals), the
// replacement rule, settling, and the log that limits auto retries.

import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { runGroup, runningNow } from '../../agents/proposals.ts'
import { file } from '../../core/contract.ts'
import { writeAtomic } from '../../core/json.ts'
import { errCode, errorMessage, logger } from '../../core/log.ts'
import { load as loadSettings } from '../../settings/settings.ts'
import type { Clock, Exec, Fetch, HistoryEntry, Kind, ProposeCx, RunCx, Stored, Who } from './types.ts'
import { ProposeError } from './types.ts'

const log = logger('approvals')

export const RUNNING = 'Already running'
// dominusd's own limit for an approval is 180 s (agents/proposals.ts
// APPROVAL_MS); every step here fits inside this, so none is cut off half way.
export const DEADLINE_S = 170
// What a step that sends something needs left to start.
export const SEND_S = 90

export type Policy = 'ask' | 'agent' | 'auto' | 'off'
// Who approved: you (the tray, the desktop app), the policy, or the
// proposing agent itself.
export type By = 'user' | 'auto' | 'agent'
export type Settled = { ok: boolean; message: string; id: string; status?: string }
export type Approval = { body?: string; drop?: readonly string[]; by?: By }
export type Proposed = { p: Stored; policy: Exclude<Policy, 'off'>; replaced: string | null; started: Promise<Settled> | null }

const ID = /^[A-Za-z0-9_-]+$/

// ------------------------------------------------------------ policy

// What Settings > Approvals says for a kind: reply has its own words (post,
// draft, agent, off); deploy, comment, general and jira always ask; the rest are
// ask, agent or auto. A value Settings doesn't know is the default.
export function policyOf(kind: string, settings: Record<string, unknown>): Policy {
  const v = settings[`approvals.${kind}`]
  if (kind === 'reply') return v === 'post' ? 'auto' : v === 'off' ? 'off' : v === 'agent' ? 'agent' : 'ask'
  if (kind === 'retry' || kind === 'manual' || kind === 'push' || kind === 'move' || kind === 'open') return v === 'auto' || v === 'agent' ? v : 'ask'
  return 'ask'
}

// ------------------------------------------------------------ the store

export type Store = {
  dir: string
  load: (id: string) => Stored | null
  save: (p: Stored) => void
  every: () => Stored[]
  unlink: (id: string) => boolean
  history: () => HistoryEntry[]
  logSettled: (p: Stored) => void
}

export function fileStore(dir = file('approvals')): Store {
  const pathOf = (id: string): string => {
    if (!ID.test(id)) throw new ProposeError(404, 'not-found', `Not an approval id: ${id}`)
    return join(dir, `${id}.json`)
  }
  const read = (path: string): Stored | null => {
    try {
      const v: unknown = JSON.parse(readFileSync(path, 'utf8'))
      return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Stored) : null
    } catch {
      return null
    }
  }
  const logFile = join(dir, 'log.jsonl')
  return {
    dir,
    load: id => (ID.test(id) ? read(pathOf(id)) : null),
    save: p => {
      mkdirSync(dir, { recursive: true })
      writeAtomic(pathOf(p.id), JSON.stringify(p, null, 2))
    },
    every: () => {
      let names: string[] = []
      try {
        names = readdirSync(dir).filter(f => f.endsWith('.json'))
      } catch (err) {
        if (errCode(err) !== 'ENOENT') log.warn('approvals folder unreadable', { path: dir, err })
      }
      return names
        .sort()
        .map(f => read(join(dir, f)))
        .filter((p): p is Stored => p !== null && typeof p.id === 'string')
    },
    unlink: id => {
      try {
        unlinkSync(pathOf(id))
        return true
      } catch (err) {
        if (errCode(err) === 'ENOENT') return false
        throw err
      }
    },
    // A line that doesn't parse (half written) is skipped alone, so the rest
    // still limit auto retries.
    history: () => {
      let text = ''
      try {
        text = readFileSync(logFile, 'utf8')
      } catch (err) {
        if (errCode(err) !== 'ENOENT') log.warn('history unreadable', { path: logFile, err })
        return []
      }
      return text.split('\n').flatMap(line => {
        try {
          const v: unknown = JSON.parse(line)
          return typeof v === 'object' && v !== null && !Array.isArray(v) ? [v as HistoryEntry] : []
        } catch {
          return []
        }
      })
    },
    logSettled: p => {
      mkdirSync(dir, { recursive: true })
      const job = (p.job ?? {}) as { id?: unknown; name?: unknown }
      const r = (p.result ?? {}) as { ok?: boolean; auto?: boolean }
      appendFileSync(logFile, `${JSON.stringify({ at: Date.now(), pr: p.pr?.key, kind: p.kind, job: job.id ?? null, name: job.name ?? null, ok: Boolean(r.ok), auto: Boolean(r.auto), claude_session: String(p.claude_session ?? '') })}\n`)
    },
  }
}

// ------------------------------------------------------------ the engine

// The copies of a Jira proposal's screenshots dominusd keeps (jira.ts), one
// folder per proposal under images/proposals/: gone with the proposal.
export function dropCopies(p: Record<string, unknown>, images = file('images')): void {
  const root = join(images, 'proposals')
  const batches = new Set(
    (Array.isArray(p.images) ? p.images : [])
      .filter((i): i is string => typeof i === 'string')
      .map(i => relative(root, i).split(sep)[0])
      .filter(b => b && b !== '..' && !b.startsWith(`..${sep}`) && /^[\w-]+$/.test(b)),
  )
  for (const b of batches) {
    try {
      rmSync(join(root, b), { recursive: true, force: true })
    } catch (err) {
      log.warn('screenshot copies not removed', { path: join(root, b), err })
    }
  }
}

export type World = {
  store: Store
  kind: (name: string) => Kind | undefined
  exec: Exec
  fetch: Fetch
  settings: () => Record<string, unknown>
  env: Record<string, string | undefined>
  now: () => number
  // A clock that starts now and ends `seconds` later; tests hand their own.
  clock: (seconds: number) => Clock
}

export function realClock(seconds: number, now = () => performance.now()): Clock {
  const end = now() + seconds * 1000
  const left = () => (end - now()) / 1000
  return {
    left,
    inTime: what => {
      if (left() < SEND_S) throw new Error(`Ran out of time before ${what}; nothing was sent`)
    },
  }
}

export const runExec: Exec = (args, opts = {}) => runGroup(args, { ...(opts.cwd ? { cwd: opts.cwd } : {}), timeout: opts.timeoutMs ?? 120_000, ...(opts.env ? { env: opts.env } : {}) })

export const realWorld = (kind: (name: string) => Kind | undefined): World => ({
  store: fileStore(),
  kind,
  exec: runExec,
  fetch: fetch as unknown as Fetch,
  settings: () => loadSettings() as Record<string, unknown>,
  env: process.env,
  now: Date.now,
  clock: s => realClock(s),
})

export type Engine = {
  propose: (req: Record<string, unknown>, who: Who) => Promise<Proposed>
  approve: (id: string, a?: Approval) => Promise<Settled>
  reject: (id: string) => Promise<Settled>
  dismiss: (id: string) => Promise<Settled>
  withdraw: (id: string) => Settled
  // Whether the proposal's kind lets its agent approve it, now.
  mayAgentApprove: (p: Stored) => boolean
  // The approvals running in this process, for tests and a planned stop.
  settled: () => Promise<void>
  isBusy: (id: string) => boolean
  // Calls `fn` each time a proposal settles (done, failed, rejected), by
  // whoever approved it. Returns what stops it.
  onSettled: (fn: (p: Stored, status: string) => void) => () => void
}

export function engine(w: World): Engine {
  // One approval of a proposal at a time. dominusd is the one process that
  // runs these, so the set is the lock; the `running` marker in the file is
  // what tells a later approval that one was cut off by a crash.
  const busy = new Set<string>()
  const running = new Set<Promise<unknown>>()
  const listeners = new Set<(p: Stored, status: string) => void>()

  const proposeCx = (): ProposeCx => ({ exec: w.exec, fetch: w.fetch, settings: w.settings(), history: w.store.history, env: w.env })

  // A busy one, or one whose `running` marker names a live process (an
  // approval another dominusd runs), may not be removed or replaced.
  const isRunning = (p: Stored): boolean => busy.has(p.id) || runningNow(p.running)

  function finish(p: Stored, status: string, ok: boolean, message: string, by: By, extra: Record<string, unknown> = {}): Settled {
    const auto = by === 'auto'
    const fields = { id: p.id, kind: p.kind, status, ok, auto, by }
    if (ok) log.info('proposal settled', fields)
    else log.error('proposal failed', { ...fields, err: message })
    p.status = status
    delete p.running
    p.result = { ok, message, at: w.now(), auto, ...extra }
    if (by === 'agent') p.approved_by = 'agent'
    // The agent heard what it approved itself in the tool's answer; anything
    // else it hears from its watcher.
    p.reported = by === 'agent'
    if (w.store.load(p.id)) w.store.save(p)
    // Posted or turned down, its screenshots have nowhere left to go.
    if (status === 'done' || status === 'rejected') dropCopies(p)
    if (status === 'done' || status === 'failed') {
      try {
        w.store.logSettled(p)
      } catch (err) {
        log.warn('history not written', { id: p.id, err })
      }
    }
    for (const fn of listeners) {
      try {
        fn(p, status)
      } catch (err) {
        log.warn('settled listener failed', { id: p.id, err })
      }
    }
    return { ok, message, id: p.id, status }
  }

  async function approve(id: string, a: Approval = {}): Promise<Settled> {
    const by = a.by ?? 'user'
    if (busy.has(id)) {
      log.warn('approval already running', { id })
      return { ok: false, message: RUNNING, id }
    }
    const p = w.store.load(id)
    if (!p) return { ok: false, message: 'That approval is gone', id }
    if (p.status !== 'pending' && p.status !== 'failed') return { ok: false, message: `Already ${p.status}`, id }
    const kind = w.kind(p.kind)
    if (!kind) return { ok: false, message: 'Proposed by an older version; ask its agent to propose it again', id }
    if (kind.isDismissOnly) return { ok: false, message: 'Nothing to approve: dismiss it once you have read it', id }
    busy.add(id)
    const work = (async (): Promise<Settled> => {
      if (a.body !== undefined && kind.isEditable && a.body !== p.body) {
        p.body = a.body
        p.edited = true
      }
      const handed = kind.handBack?.(p, a.drop ?? [])
      if (handed) return finish(p, 'handed', true, handed.message, by, handed.extra)
      // Found here, with the lock ours, the run that wrote it was killed
      // before it could say how far it got: it may have sent something, and
      // running it again blind could post twice.
      if (p.running) {
        log.warn('approval was cut off', { id, started: (p.running as { at?: unknown }).at })
        return finish(p, 'failed', false, 'An earlier approval of this was cut off part way; check the PR, then try again', by)
      }
      p.running = { at: w.now(), pid: process.pid }
      w.store.save(p)
      const cx: RunCx = { exec: w.exec, fetch: w.fetch, clock: w.clock(DEADLINE_S), env: w.env }
      try {
        const done = await kind.run(p, cx)
        return finish(p, 'done', true, done.message, by, done.extra)
      } catch (err) {
        return finish(p, 'failed', false, errorMessage(err), by)
      }
    })()
      .catch((err: unknown): Settled => {
        // Settling itself failed (the disk): said, not thrown at the caller.
        log.error('approval failed', { id, err })
        return { ok: false, message: errorMessage(err), id }
      })
      .finally(() => busy.delete(id))
    running.add(work)
    void work.finally(() => running.delete(work))
    return work
  }

  function mayAgentApprove(p: Stored): boolean {
    const kind = w.kind(p.kind)
    if (!kind || p.kind === 'deploy') return false
    if (policyOf(p.kind, w.settings()) !== 'agent') return false
    return !kind.mustAsk?.(p, proposeCx())
  }

  async function propose(req: Record<string, unknown>, who: Who): Promise<Proposed> {
    const name = typeof req.kind === 'string' ? req.kind : ''
    const kind = w.kind(name)
    if (!kind) throw new ProposeError(422, 'invalid', `kind must be one of reply, push, open, retry, manual, deploy, move, comment, general, jira, notice`, 'kind')
    const cx = proposeCx()
    let policy = policyOf(name, cx.settings)
    if (policy === 'off') throw new ProposeError(422, 'kind-off', `Settings > Approvals turns ${name} off`)
    const built = await kind.build(req, who, cx)
    const at = w.now()
    const p: Stored = {
      ...built,
      id: `${at}-${built.kind}-${randomBytes(3).toString('hex')}`,
      at,
      status: 'pending',
      session: who.session,
      claude_session: who.session,
      pane: who.pane,
      tmux: who.tmux,
    }
    // The kind may change on the way (GitHub's manual jobs are deploys).
    if (p.kind !== name) policy = policyOf(p.kind, cx.settings)
    policy = kind.policy?.(p, cx.settings) ?? policy
    if (p.kind === 'deploy' || kind.mustAsk?.(p, cx)) policy = 'ask'
    let replaced: string | null
    try {
      if (policy === 'off') throw new ProposeError(422, 'kind-off', `Settings > Approvals turns ${p.kind} off`)
      replaced = replaceOlder(p)
    } catch (err) {
      dropCopies(p)
      throw err
    }
    w.store.save(p)
    log.info('proposed', { id: p.id, kind: p.kind, mode: policy, pr: p.pr.key, replaced })
    const started = policy === 'auto' ? approve(p.id, { by: 'auto' }) : null
    return { p, policy, replaced, started }
  }

  // An older one by the same agent about the same thing (same PR or
  // ticket, same kind and comment or job) gives way, unless it's being
  // approved now.
  function replaceOlder(p: Stored): string | null {
    let replaced: string | null = null
    for (const old of w.store.every()) {
      const same = old.pr?.key === p.pr.key && old.key === p.key && old.session === p.session && (old.status === 'pending' || old.status === 'failed')
      if (!same) continue
      if (isRunning(old)) throw new ProposeError(409, 'running', `${old.id} is being approved right now; wait for its outcome`)
      w.store.unlink(old.id)
      dropCopies(old)
      replaced = old.id
    }
    return replaced
  }

  async function reject(id: string): Promise<Settled> {
    if (busy.has(id)) return { ok: false, message: RUNNING, id }
    const p = w.store.load(id)
    if (!p) return { ok: false, message: 'That approval is gone', id }
    if (p.status !== 'pending') return { ok: false, message: `Already ${p.status}`, id }
    return finish(p, 'rejected', true, 'Rejected', 'user')
  }

  async function dismiss(id: string): Promise<Settled> {
    const p = w.store.load(id)
    if (!p) return { ok: false, message: 'That approval is gone', id }
    if (isRunning(p)) return { ok: false, message: "It's being approved right now", id }
    w.store.unlink(id)
    dropCopies(p)
    log.info('proposal dismissed', { id, kind: p.kind })
    return { ok: true, message: 'Dismissed', id }
  }

  // The proposing agent takes its own away: nothing is sent. A hand-back is
  // withdrawn once its session has done it.
  function withdraw(id: string): Settled {
    const p = w.store.load(id)
    if (!p) throw new ProposeError(404, 'not-found', 'That proposal is gone')
    if (p.status === 'done' || p.status === 'rejected') throw new ProposeError(409, 'already-settled', `Already ${p.status}`)
    if (isRunning(p)) throw new ProposeError(409, 'running', 'It is being approved right now')
    w.store.unlink(id)
    dropCopies(p)
    log.info('proposal withdrawn', { id, kind: p.kind, status: p.status })
    return { ok: true, message: 'Withdrawn', id, status: p.status }
  }

  return {
    propose,
    approve,
    reject,
    dismiss,
    withdraw,
    mayAgentApprove,
    isBusy: id => busy.has(id),
    settled: async () => {
      while (running.size) await Promise.all([...running])
    },
    onSettled: fn => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
}
