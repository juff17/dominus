import { randomBytes } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { keepSettled, runGroup, runningHere, runningNow, takeOut, withProposalLock, withTries } from '../../agents/proposals.ts'
import { file } from '../../core/contract.ts'
import { isRecord, rec, records, str } from '../../core/json.ts'
import { LockHeld } from '../../core/lock.ts'
import { errCode, errorMessage, logger, warnOnce } from '../../core/log.ts'
import { type Only, jsonNames, stateFolder, stateLines } from '../../core/state-file.ts'
import { Policy, type Rule, placeOf } from '../../settings/automations.ts'
import { load as loadSettings } from '../../settings/settings.ts'
import { t } from '../../core/text.ts'
import { maySkipImages, needsYouToPost, pasteInto, pasteRefused, takeOutPasted } from './attachments.ts'
import { JobKind } from './babysit-kinds.ts'
import { titled } from './headline.ts'
import { decide } from './policy.ts'
import { dueRunner } from './scheduled.ts'
import { historyEntry, isLongSettled, mayBeSent, maybeText, sameThing } from './settled.ts'
import { type SettledApproval, addTry, pinTries, withLateTries } from './tries.ts'
import type { Clock, Exec, Fetch, HandBack, HistoryEntry, Kind, ProposeCx, RunCx, Stored, Who } from './types.ts'
import { By, OnlyUserError, OutdatedError, ProposeError } from './types.ts'

const log = logger('approvals')

const RUNNING = 'Already running'
const CUT_OFF = 'An earlier approval of this was cut off part way; check the PR, then try again'
export const DEADLINE_S = 170
export const SEND_S = 90

export type Settled = { ok: boolean; message: string; id: string; status?: string }
export type Approval = { body?: string; images?: readonly string[]; dropImages?: readonly string[]; drop?: readonly string[]; skipImages?: boolean; by?: By; isDue?: boolean }
type Proposed = { p: Stored; policy: Exclude<Policy, 'off'>; replaced: string | null; started: Promise<Settled> | null }

const ID = /^[A-Za-z0-9_-]+$/
const HISTORY_MOST = 512 * 1024
const PUT_AWAY_EVERY_MS = 3600_000

export type Store = {
  dir: string
  locked: <T>(id: string, fn: () => T) => T
  load: (id: string) => Stored | null
  save: (p: Stored) => void
  every: (only?: Only) => Stored[]
  takeOut: (id: string) => boolean
  keep: (p: Stored) => void
  history: () => HistoryEntry[]
  logSettled: (p: Stored) => void
}

export function fileStore(dir = file('approvals')): Store {
  const nameOf = (id: string): string => {
    if (!ID.test(id)) throw new ProposeError(404, 'not-found', `Not an approval id: ${id}`)
    return `${id}.json`
  }
  const folder = () => stateFolder(dir, { pretty: true })
  const read = (name: string): Stored | null => {
    const r = folder().read(name)
    if (!r.found) warnOnce(log, 'approval unreadable', r.err, { path: join(dir, name) })
    return r.found && isRecord(r.value) ? (r.value as Stored) : null
  }
  const logFile = join(dir, 'log.jsonl')
  return {
    dir,
    locked: (id, fn) => (ID.test(id) ? withProposalLock(dir, id, fn) : fn()),
    load: id => (ID.test(id) ? read(nameOf(id)) : null),
    save: p => folder().write(nameOf(p.id), p),
    every: only =>
      jsonNames(folder(), err => {
        if (errCode(err) !== 'ENOENT') log.warn('approvals folder unreadable', { path: dir, err })
      }, only)
        .flatMap(name => {
          const p = read(name)
          return p && name === `${p.id}.json` ? [p] : []
        }),
    takeOut: id => takeOut(dir, nameOf(id)),
    keep: p => keepSettled(dir, nameOf(p.id), p),
    history: () => {
      try {
        return stateLines(logFile).read().filter((v): v is HistoryEntry => isRecord(v))
      } catch (err) {
        log.warn('history unreadable', { path: logFile, err })
        return []
      }
    },
    logSettled: p => stateLines(logFile).add(historyEntry(p, Date.now()), HISTORY_MOST),
  }
}

export function dropCopies(p: Record<string, unknown>, images = file('images')): void {
  const root = join(images, 'proposals')
  const batches = new Set(
    [p.images, p.files]
      .flatMap(list => (Array.isArray(list) ? list : []))
      .filter((i): i is string => typeof i === 'string')
      .map(i => relative(root, i).split(sep)[0])
      .filter(b => b && b !== '..' && !b.startsWith(`..${sep}`) && /^[\w-]+$/.test(b)),
  )
  for (const b of batches) {
    try {
      rmSync(join(root, b), { recursive: true, force: true })
    } catch (err) {
      log.warn('attachment copies not removed', { path: join(root, b), err })
    }
  }
}

export type World = {
  store: Store
  kind: (name: string) => Kind | undefined
  exec: Exec
  fetch: Fetch
  rules: () => readonly Rule[]
  mayRunManual: () => boolean
  env: Record<string, string | undefined>
  now: () => number
  clock: (seconds: number) => Clock
  refresh?: () => void
  tryOf?: (p: Stored, by: By) => SettledApproval | null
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
  fetch,
  rules: () => loadSettings().automations,
  mayRunManual: () => loadSettings()['monitors.pipelines.runManual'],
  env: process.env,
  now: Date.now,
  clock: s => realClock(s),
})

const MANUAL: ReadonlySet<string> = new Set([JobKind.Manual, JobKind.Deploy])

type Claim = { p: Stored; kind: Kind; handed: HandBack | null; wasCutOff: boolean }
type OnSettled = (p: Stored, status: string, by: By) => void

export type Engine = {
  propose: (req: Record<string, unknown>, who: Who, isByUser?: boolean) => Promise<Proposed>
  approve: (id: string, a?: Approval) => Promise<Settled>
  reject: (id: string) => Promise<Settled>
  dismiss: (id: string) => Promise<Settled>
  withdraw: (id: string) => Settled
  mayAgentApprove: (p: Stored) => boolean
  settled: () => Promise<void>
  isBusy: (id: string) => boolean
  isSending: () => boolean
  onSending: (fn: () => void) => void
  underWay: () => string[]
  onSettled: (fn: OnSettled) => () => void
  settleCutOff: () => void
  saveUnsaved: () => void
  hasUnsaved: () => boolean
  hasScheduled: () => boolean
  tick: () => Promise<number>
}

export function engine(w: World): Engine {
  const busy = new Set<string>()
  const running = new Set<Promise<unknown>>()
  const listeners = new Set<OnSettled>()
  const unsaved = new Map<string, { p: Stored; running: unknown }>()
  let putAwayAt = Number.NEGATIVE_INFINITY
  let tellSending: () => void = () => {}

  const proposeCx = (): ProposeCx => ({ exec: w.exec, fetch: w.fetch, history: w.store.history, env: w.env })

  const isRunning = (p: Stored): boolean => busy.has(p.id) || runningNow(p.running)
  const runCx = (): RunCx => ({ exec: w.exec, fetch: w.fetch, clock: w.clock(DEADLINE_S), env: w.env })
  const approverOf = (by: unknown): By => Object.values(By).find(b => b === by) ?? By.User
  const runDue = dueRunner({ kind: name => w.kind(name), runCx, run: p => approve(p.id, { by: approverOf(p.scheduled_by), isDue: true }) })
  const isCutOff = (p: Stored): boolean => Boolean(p.running) && !isRunning(p) && !unsaved.has(p.id) && !w.kind(p.kind)?.handBack?.(p, [])

  function claimCutOff(id: string): { p: Stored; by: By } | null {
    const p = w.store.load(id)
    if (!p || !isCutOff(p)) return null
    const { at, by: said } = p.running as { at?: unknown; by?: unknown }
    const by = approverOf(said)
    log.warn('approval was cut off', { id, started: at })
    p.running = runningHere(w.now(), by)
    w.store.save(p)
    return { p, by }
  }

  function settleCutOff(): void {
    w.refresh?.()
    for (const { id, running: was } of w.store.every('open')) {
      if (!was) continue
      try {
        const cut = w.store.locked(id, () => claimCutOff(id))
        if (cut) finish(cut.p, 'failed', false, CUT_OFF, cut.by, { isCutOff: true })
      } catch (err) {
        warnOnce(log, 'cut off approval not settled', err, { id })
      }
    }
  }

  function saveUnsaved(): void {
    for (const [id, { p, running: was }] of unsaved) {
      try {
        const isSaved = w.store.locked(id, () => {
          const now = w.store.load(id)
          const isSame = JSON.stringify(now?.running) === JSON.stringify(was)
          if (now && isSame) w.store.save(withTries(p, records(now.tries)))
          else if (now) w.store.save(withLateTries(now, p))
          else w.store.keep(p)
          return isSame
        })
        unsaved.delete(id)
        logOutcome(p)
        log.info(isSaved ? 'outcome saved late' : 'late outcome dropped', { id, status: p.status })
      } catch (err) {
        warnOnce(log, 'outcome still not saved', err, { id })
      }
    }
  }

  function putAway(p: Stored): void {
    try {
      w.store.locked(p.id, () => w.store.takeOut(p.id))
      dropCopies(p)
      log.info('settled proposal put away', { id: p.id, kind: p.kind, status: p.status })
    } catch (err) {
      warnOnce(log, 'settled proposal not put away', err, { id: p.id })
    }
  }

  async function tick(): Promise<number> {
    const at = w.now()
    saveUnsaved()
    settleCutOff()
    if (at - putAwayAt >= PUT_AWAY_EVERY_MS) {
      putAwayAt = at
      for (const p of w.store.every()) if (isLongSettled(p, at) && !isRunning(p)) putAway(p)
    }
    const ran = await runDue(w.store.every('open').filter(p => p.status === 'scheduled' && !isRunning(p)))
    if (ran) log.info('scheduled approvals ran', { n: ran, ms: w.now() - at })
    return ran
  }

  function saveSettled(p: Stored): void {
    const save = (): void => {
      const now = w.store.load(p.id)
      if (now) w.store.save(records(now.tries).length ? withTries(p, records(now.tries)) : p)
      else if (records(p.tries).length) w.store.keep(p)
    }
    try {
      w.store.locked(p.id, save)
    } catch (err) {
      if (!(err instanceof LockHeld)) throw err
      log.warn('outcome saved without its lock', { id: p.id, err })
      save()
    }
  }

  function logOutcome(p: Stored): void {
    if (p.status !== 'done' && p.status !== 'failed') return
    try {
      w.store.logSettled(p)
    } catch (err) {
      log.warn('history not written', { id: p.id, err })
    }
  }

  function noteTry(p: Stored, by: By): void {
    try {
      addTry(p, w.tryOf?.(p, by) ?? null)
    } catch (err) {
      log.error('approval not in the history', { id: p.id, status: p.status, err })
    }
  }

  function finish(p: Stored, status: string, ok: boolean, message: string, by: By, extra: Record<string, unknown> = {}, isLate = false): Settled {
    const auto = by === By.Auto
    const fields = { id: p.id, kind: p.kind, status, ok, auto, by }
    if (ok) log.info('proposal settled', fields)
    else log.error('proposal failed', { ...fields, err: message })
    const was = p.running
    p.status = status
    delete p.running
    p.result = { ok, message, at: w.now(), auto, ...extra }
    if (by === By.Agent) p.approved_by = 'agent'
    p.reported = by === By.Agent && !extra.isCutOff && !isLate
    noteTry(p, by)
    logOutcome(p)
    try {
      saveSettled(p)
    } catch (err) {
      if (!was) throw err
      log.error('outcome not saved', { id: p.id, status, err })
      unsaved.set(p.id, { p, running: was })
    }
    if (status === 'done' || status === 'rejected') dropCopies(p)
    for (const fn of listeners) {
      try {
        fn(p, status, by)
      } catch (err) {
        log.warn('settled listener failed', { id: p.id, err })
      }
    }
    return { ok, message, id: p.id, status }
  }

  function claim(id: string, a: Approval): Claim | Settled {
    const p = w.store.load(id)
    if (!p) return { ok: false, message: 'That approval is gone', id }
    const isDue = a.isDue === true && p.status === 'scheduled'
    if (p.status !== 'pending' && p.status !== 'failed' && !isDue) return { ok: false, message: `Already ${p.status}`, id }
    if (a.by !== undefined && a.by !== By.User && (p.result as { isCutOff?: unknown } | undefined)?.isCutOff) return { ok: false, message: CUT_OFF, id }
    const tried = rec(p.result)
    if (tried.isForUser === true && a.by !== undefined && a.by !== By.User) return { ok: false, message: str(tried.message), id }
    const kind = w.kind(p.kind)
    if (!kind) return { ok: false, message: 'Proposed by an older version; ask its agent to propose it again', id }
    if (a.by !== undefined && a.by !== By.User && MANUAL.has(p.kind) && !w.mayRunManual()) return { ok: false, message: t('monitors.pipes.notes.manualOff'), id }
    if (kind.isDismissOnly) return { ok: false, message: 'Nothing to approve: dismiss it once you have read it', id }
    if (runningNow(p.running)) return { ok: false, message: RUNNING, id }
    pinTries(p)
    if (a.body !== undefined && kind.isEditable && a.body !== p.body) {
      p.body = a.body
      p.edited = true
    }
    if (a.dropImages?.length) takeOutPasted(p, a.dropImages, w.env)
    if (a.images?.length) {
      const refused = pasteRefused(p)
      if (refused) return { ok: false, message: refused, id }
      try {
        pasteInto(p, a.images, w.env)
      } catch (err) {
        return { ok: false, message: errorMessage(err), id }
      }
    }
    if (a.skipImages !== undefined) {
      if (!maySkipImages(p)) return { ok: false, message: 'Only a new PR or a push can leave its screenshots out', id }
      p.skip_images = a.skipImages
    } else if (a.by !== undefined && a.by !== By.User && needsYouToPost(p)) p.skip_images = true
    const handed = kind.handBack?.(p, a.drop ?? []) ?? null
    const wasCutOff = !handed && Boolean(p.running)
    if (wasCutOff) log.warn('approval was cut off', { id, started: (p.running as { at?: unknown }).at })
    p.running = runningHere(w.now(), a.by ?? By.User)
    w.store.save(p)
    return { p, kind, handed, wasCutOff }
  }

  async function approve(id: string, a: Approval = {}): Promise<Settled> {
    const by = a.by ?? By.User
    if (busy.has(id)) {
      log.warn('approval already running', { id })
      return { ok: false, message: RUNNING, id }
    }
    let claimed: Claim | Settled
    try {
      claimed = w.store.locked(id, () => claim(id, a))
    } catch (err) {
      log.error('approval failed', { id, err })
      return { ok: false, message: err instanceof LockHeld ? 'Its agent is still updating this approval; try again' : errorMessage(err), id }
    }
    if (!('p' in claimed)) return claimed
    const { p, kind, handed, wasCutOff } = claimed
    busy.add(id)
    const work = (async (): Promise<Settled> => {
      if (handed) return finish(p, 'handed', true, handed.message, by, handed.extra)
      if (wasCutOff) return finish(p, 'failed', false, CUT_OFF, by, { isCutOff: true })
      const was = rec(p.result)
      const isForUser = was.isForUser === true || was.isCutOff === true
      try {
        const done = await kind.run(p, runCx())
        if (done.isLater) {
          p.scheduled_by = by
          return finish(p, 'scheduled', true, done.message, by, done.extra, a.isDue)
        }
        return finish(p, 'done', true, done.message, by, done.extra, a.isDue)
      } catch (err) {
        return finish(p, 'failed', false, errorMessage(err), by, err instanceof OutdatedError ? { isFinal: true } : isForUser || err instanceof OnlyUserError ? { isForUser: true } : {}, a.isDue)
      }
    })()
      .catch((err: unknown): Settled => {
        log.error('approval failed', { id, err })
        return { ok: false, message: errorMessage(err), id }
      })
      .finally(() => busy.delete(id))
    running.add(work)
    if (running.size === 1) tellSending()
    void work.finally(() => {
      running.delete(work)
      if (!running.size) tellSending()
    })
    return work
  }

  const needsYou = (p: Stored, kind: Kind, cx: ProposeCx): boolean => kind.mustAsk?.(p, cx) === true || mayBeSent(p, cx.history())

  function mayAgentApprove(p: Stored): boolean {
    const kind = w.kind(p.kind)
    if (!kind || p.kind === 'deploy' || (MANUAL.has(p.kind) && !w.mayRunManual())) return false
    const { policy } = decide(p, w.rules())
    if (policy !== Policy.Agent && policy !== Policy.Auto) return false
    return !needsYou(p, kind, proposeCx())
  }

  async function propose(req: Record<string, unknown>, who: Who, isByUser = false): Promise<Proposed> {
    const name = typeof req.kind === 'string' ? req.kind : ''
    const kind = w.kind(name)
    if (!kind) throw new ProposeError(422, 'invalid', `kind must be one of reply, push, open, retry, manual, deploy, move, comment, general, delete, resolve, jira, notice, worktree`, 'kind')
    if (MANUAL.has(name) && !w.mayRunManual()) throw new ProposeError(422, 'kind-off', t('monitors.pipes.notes.manualOff'))
    const cx = proposeCx()
    const built = await kind.build(req, who, cx)
    const at = w.now()
    const p: Stored = {
      ...built,
      pr: await titled(cx, built.pr),
      id: `${at}-${built.kind}-${randomBytes(3).toString('hex')}`,
      at,
      status: 'pending',
      session: who.session,
      claude_session: who.session,
      pane: who.pane,
      tmux: who.tmux,
    }
    if (mayBeSent(p, cx.history())) p.briefing = [maybeText(p.kind), str(p.briefing)].filter(Boolean).join('\n\n')
    const said = decide(p, w.rules())
    const policy: Policy = isByUser ? Policy.Ask : said.policy !== Policy.Off && needsYou(p, kind, cx) ? Policy.Ask : said.policy
    let replaced: string | null
    try {
      if (policy === Policy.Off) throw new ProposeError(422, 'kind-off', t('automations.notes.off', { place: said.off ? placeOf(said.off) : p.kind }))
      replaced = saveInPlaceOfOlder(p, who.ids)
    } catch (err) {
      if (!w.store.load(p.id)) dropCopies(p)
      throw err
    }
    log.info('proposed', { id: p.id, kind: p.kind, mode: policy, pr: p.pr.key, replaced })
    const started = isByUser ? approve(p.id, { by: By.User }) : policy === Policy.Auto ? approve(p.id, { by: By.Auto }) : null
    return { p, policy, replaced, started }
  }

  function saveInPlaceOfOlder(p: Stored, ids: readonly string[] = [p.session]): string | null {
    const older = w.store.every().filter(old => sameThing(old, p) && ids.includes(old.session) && (old.status === 'pending' || old.status === 'failed' || old.status === 'scheduled' || (old.status === 'handed' && old.reported === true)))
    const refuseSending = (old: Stored): void => {
      if (isRunning(old)) throw new ProposeError(409, 'running', `${old.id} is being approved right now; wait for its outcome`)
    }
    older.forEach(refuseSending)
    let removed = 0
    try {
      w.store.locked(p.id, () => {
        w.store.save(p)
        for (const old of older) {
          w.store.locked(old.id, () => {
            refuseSending(w.store.load(old.id) ?? old)
            w.store.takeOut(old.id)
          })
          removed++
        }
      })
    } catch (err) {
      if (!removed && w.store.load(p.id)) w.store.takeOut(p.id)
      throw err
    }
    older.forEach(old => dropCopies(old))
    return older.at(-1)?.id ?? null
  }

  async function reject(id: string): Promise<Settled> {
    if (busy.has(id)) return { ok: false, message: RUNNING, id }
    const p = w.store.load(id)
    if (!p) return { ok: false, message: 'That approval is gone', id }
    if (isRunning(p)) return { ok: false, message: RUNNING, id }
    if (p.status !== 'pending' && p.status !== 'scheduled') return { ok: false, message: `Already ${p.status}`, id }
    return finish(p, 'rejected', true, p.status === 'scheduled' ? 'Canceled before it ran' : 'Rejected', By.User)
  }

  async function dismiss(id: string): Promise<Settled> {
    const p = w.store.locked(id, () => {
      const found = w.store.load(id)
      if (found && !isRunning(found)) w.store.takeOut(id)
      return found
    })
    if (!p) return { ok: false, message: 'That approval is gone', id }
    if (isRunning(p)) return { ok: false, message: 'It’s being approved right now', id }
    dropCopies(p)
    log.info('proposal dismissed', { id, kind: p.kind })
    return { ok: true, message: 'Dismissed', id }
  }

  function withdraw(id: string): Settled {
    const p = w.store.locked(id, () => {
      const found = w.store.load(id)
      if (!found) throw new ProposeError(404, 'not-found', 'That proposal is gone')
      if (found.status === 'done' || found.status === 'rejected') throw new ProposeError(409, 'already-settled', `Already ${found.status}`)
      if (isRunning(found)) throw new ProposeError(409, 'running', 'It is being approved right now')
      w.store.takeOut(id)
      return found
    })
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
    isSending: () => running.size > 0,
    onSending: fn => {
      tellSending = fn
    },
    underWay: () => [...busy],
    onSettled: fn => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    settleCutOff,
    saveUnsaved,
    hasUnsaved: () => unsaved.size > 0,
    hasScheduled: () => w.store.every('open').some(p => p.status === 'scheduled'),
    tick,
  }
}
