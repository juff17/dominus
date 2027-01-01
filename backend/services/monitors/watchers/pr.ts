import { resolve } from 'node:path'

import { ApiError, AuthError, CLI, ForgeKind, loginHint } from '../../../core/forge.ts'
import { Level, errorMessage } from '../../../core/log.ts'
import type { Git } from '../../../core/git.ts'
import { rec } from '../../../core/json.ts'
import type { HostResult } from '../../../clients/forge/prs.ts'
import { type Spec, OptKind, fail, parse } from '../../../agents/watching/args.ts'
import { type Notes, NotesError, loadNotes, notesPath, prBase, prKey, setNotes, showNotes } from './babysit.ts'
import { type Desk, type Tell, Unreachable, apiDesk, leaveNote, retryScheduled, tellOutcomes, withdrawn } from './desk.ts'
import { sessionOr } from '../../../agents/watching/cli.ts'
import { type After, type AfterCx, type MergeRun, afterOf, answerAfter, askAgain, startAfter, stepAfter } from './pr-after.ts'
import { reportChecks } from './pr-checks.ts'
import { cleanedWorktree } from './pr-cleanup.ts'
import { type PrForge, type Snap, LOG, prUrl } from './pr-forge.ts'
import { takeLock } from './pr-lock.ts'
import { supersedeOlder, tellHandoffs } from './pr-pushes.ts'
import { findRemote } from './pr-remote.ts'
import { babysitSettings } from './pr-settings.ts'
import { filled, show, textIn } from '../../../agents/watching/reply.ts'
import { keepQuiet } from '../../../agents/watching/quiet.ts'
import { type Shared, cachedHosts, sharedMark } from './shared-read.ts'
import { type Emit, Exit, FIRST_CALL_WAITS, type Held, type Say, type Sleep, type State, type Write, emitter, errFields, firstCall, flat, isRetryable, isShape, loadState, once, pollFailed, saveState, sessionState, settings, sleepS, stoppedByUser } from '../../../agents/watching/shared.ts'

const COMMAND = 'dominus-watch-pr'

export type PrState = State & { comments: Set<unknown>; resolved?: Set<unknown> }
const SETS = ['comments', 'events'] as const
export const UPGRADED = '_upgraded'

export function loadPrState(path: string): PrState | null {
  const state = loadState(path, SETS) as PrState | null
  if (state !== null) {
    if (!('resolved' in state)) state[UPGRADED] = true
    state.resolved = new Set(Array.isArray(state.resolved) ? state.resolved : [])
  }
  return state
}

export function savePrState(path: string, state: PrState): void {
  const rest = Object.fromEntries(Object.entries(state).filter(([k]) => k !== 'resolved' && k !== UPGRADED))
  saveState(path, { ...rest, resolved: state.resolved ?? new Set() }, [...SETS, 'resolved'])
}

export type Note = (title: string, message: string) => void

export function report(snap: Snap, state: PrState, me: string, stuckAfter: number, say: Say, note: Note): void {
  const { emit } = say
  const sha = textIn(snap.sha, 'the head sha')
  const sh = sha.slice(0, 8)
  const fresh = (state.sha ?? null) !== sha

  if (filled(state.sha) && state.sha !== sha) emit('push', `head moved to ${sh}`)
  state.sha = sha
  if (fresh) delete state.conflict

  const behind = snap.behind ?? null
  const rebase = snap.needs_rebase ?? null
  const conflict = snap.conflict ?? null
  if (conflict !== null && conflict !== (state.conflict ?? null)) {
    if (filled(conflict)) emit('conflict', `${show(snap.branch)} has merge conflicts with ${show(snap.base)}`)
    state.conflict = conflict
  }
  const lagging = filled(behind) || filled(rebase)
  if (rebase !== null) {
    const prev = Array.isArray(state.lagging) ? state.lagging : []
    const [wasLagging = false, wasRebase = false] = prev
    const toldBehind = prev.length >= 4 ? prev[2] : behind
    const toldSha = prev.length >= 4 ? prev[3] : sha
    const flipped = lagging !== wasLagging || rebase !== wasRebase
    const further = lagging && (Number(behind ?? 0) > Number(toldBehind ?? 0) || sha !== toldSha)
    if (lagging && (flipped || further)) emit('behind', `${show(snap.branch)} is ${show(behind)} commit(s) behind ${show(snap.base)}${filled(rebase) ? ', and the host requires a rebase before merge' : ''}`)
    state.lagging = [lagging, rebase, behind, sha]
  }

  reportChecks({ sha, checks: snap.checks, runs_open: snap.runs_open, isFresh: fresh }, state, stuckAfter, say, (what, line) => {
    if (settings()['prBabysit.notifyStage']) note(`${show(snap.branch)}: ${what}`, line)
  })

  if (snap.state === 'open') {
    const standing = new Set(snap.reviews.map(r => `review:${show(r.id)}`))
    for (const key of state.events) if (typeof key === 'string' && key.startsWith('review:approval:') && !standing.has(key)) state.events.delete(key)
  }
  for (const r of snap.reviews) {
    if (r.author !== me && once(state, `review:${show(r.id)}`)) emit('review', `@${show(r.author)} ${show(r.state)} ${show(r.url)}`)
  }

  if (!state.resolved) state.resolved = new Set()
  const quiet = state.resolved
  if (filled(state[UPGRADED])) {
    for (const c of snap.comments) if (filled(c.resolved) && !state.comments.has(c.id)) quiet.add(c.id)
  }
  delete state[UPGRADED]
  const known = new Set(snap.comments.filter(c => filled(c.thread) && (state.comments.has(c.id) || quiet.has(c.id))).map(c => c.thread))
  for (const c of snap.comments) {
    if (state.comments.has(c.id)) continue
    if (filled(c.resolved) && (quiet.has(c.id) || !known.has(c.thread ?? null))) {
      quiet.add(c.id)
      continue
    }
    state.comments.add(c.id)
    if (c.author === me) continue
    const where = filled(c.where) ? ` on ${show(c.where)}` : ''
    emit('comment', `@${show(c.author)}${where}: "${flat(c.body, 240)}" id=${show(c.id)} ${show(c.url)}`)
  }
}

const APPROVAL_CHECK = 2
const FULL_READ_S = 300
type PrArgs = { url: string; cwd: string; interval: number; stuckAfter: number; session: string | null; once: boolean; set: string[] | null; isRecalling: boolean }

export type PrDeps = {
  write: Write
  sleep?: Sleep
  parseUrl?: (url: string) => [PrForge, number] | null
  findRemote?: (forge: PrForge, cwd: string) => Promise<string | null>
  preflight?: boolean
  takeLock?: (base: string, session: string) => Promise<Held | object | null>
  desk?: Desk
  note?: Note
  hosts?: () => readonly HostResult[]
  now?: () => number
  git?: Git
}

class Watch {
  readonly args: PrArgs
  readonly forge: PrForge
  readonly n: number
  readonly base: string
  remote: string
  readonly me: string
  readonly path: string | null
  readonly state: PrState
  notes: Notes
  failures = 0
  attached = false
  mark: string | null = null
  readAt = 0
  how: string | null = null
  isHeld = false
  readonly errorAfter: number
  readonly log: typeof LOG
  readonly emit: Emit
  readonly quiet: Emit
  readonly deps: PrDeps
  readonly pipelines = new Set<string>()
  readonly desk: Desk
  readonly note: Note

  constructor(args: PrArgs, forge: PrForge, n: number, base: string, remote: string, me: string, emit: Emit, deps: PrDeps) {
    this.args = args
    this.forge = forge
    this.n = n
    this.base = base
    this.remote = remote
    this.me = me
    this.emit = emit
    this.quiet = emitter(LOG.child({ isQuiet: true }), line => keepQuiet(this.state, line, this.now()))
    this.deps = deps
    this.desk = deps.desk ?? apiDesk
    this.note = deps.note ?? ((title, message) => leaveNote(this.desk, title, message, LOG))
    const session = args.session ?? ''
    this.path = args.once ? null : sessionState(base, session, [notesPath(base, session)])
    this.state = (this.path ? loadPrState(this.path) : null) ?? { comments: new Set(), events: new Set() }
    this.notes = this.path ? loadNotes(notesPath(base, session)) : {}
    this.errorAfter = Math.ceil(settings()['prBabysit.errorAfter'])
    this.log = LOG.child({ pr: prKey(forge, n), session: args.session ?? undefined })
    this.log.info('watch started', { interval: args.interval, stuckAfter: args.stuckAfter, once: args.once })
  }

  attach(snap: Snap): void {
    const notes = this.notes
    const upstream = this.remote
    this.remote = notes.remote || this.remote
    const fork = filled(snap.fork) ? ' (from a fork)' : ''
    const open = snap.comments.filter(c => !filled(c.resolved) && c.author !== this.me).length
    const saved = Object.keys(notes).length ? ` | saved: ${showNotes(notes)}` : ''
    const where = `branch ${show(snap.branch)}${fork} -> ${show(snap.base)}`
    const pace = `polling every ${this.args.interval}s`
    const say = this.remember('watch', this.whereOf(snap)) ? this.emit : this.quiet
    say('watch', `${filled(this.state.sha) ? 'resumed' : 'attached'} ${show(snap.url)} "${flat(snap.title, 80)}", ${where}, head ${show(snap.sha)}, remote ${this.remote}, ${open} open comment(s), ${pace}${saved}`)
    this.attached = true
    const base = snap.base || ''
    const facts = [snap.branch, this.remote, base, upstream]
    const now = [notes.branch ?? null, notes.remote ?? null, notes.base ?? '', notes.base_remote ?? null]
    if (this.path && !facts.every((f, i) => f === now[i])) {
      this.notes = setNotes(notesPath(this.base, this.args.session ?? ''), [`branch=${show(snap.branch)}`, `remote=${this.remote}`, `base=${show(base)}`, `base_remote=${upstream}`])
    }
  }

  noteMove(snap: Snap): void {
    const { branch = '', base = '' } = this.notes
    const now = { branch: show(snap.branch), base: show(snap.base) }
    if (!this.path || (branch === now.branch && base === now.base)) return
    this.notes = setNotes(notesPath(this.base, this.args.session ?? ''), [`branch=${now.branch}`, `base=${now.base}`])
    this.remote = this.notes.remote || this.remote
    this.remember('watch', this.whereOf(snap))
    const where = `branch ${now.branch} -> ${now.base}`
    this.emit('watch', base === now.base ? where : `the PR goes into ${now.base} now, not ${base}: ${where}`)
  }

  whereOf(snap: Snap): string {
    const fork = filled(snap.fork) ? ' (from a fork)' : ''
    return `branch ${show(snap.branch)}${fork} -> ${show(snap.base)}, remote ${this.remote}, polling every ${this.args.interval}s`
  }

  now(): number {
    return (this.deps.now ?? Date.now)()
  }

  sharedRead(): Shared {
    const forge = this.forge.cli === CLI.gh ? 'gh' : 'gl'
    const shared = sharedMark((this.deps.hosts ?? cachedHosts)(), { forge, host: this.forge.host, project: this.forge.project, n: this.n }, settings(), this.now())
    const how = 'mark' in shared ? 'shared' : shared.why
    if (how !== this.how) {
      if ('why' in shared) this.log.info('shared read off', { why: shared.why })
      else this.log.info('shared read on', {})
      this.how = how
    }
    return shared
  }

  async tellHandoffs(url: string): Promise<void> {
    if (this.path && (await tellHandoffs(this.desk, url, this.state, this.args.session ?? '', this.emit, this.log))) savePrState(this.path, this.state)
  }

  remember(tag: 'watch' | 'settings', what: string): boolean {
    const said = rec(this.state.said)
    if (said[tag] === what) return false
    this.state.said = { ...said, [tag]: what }
    return true
  }

  tellSettings(): boolean {
    const now = settingsText(this.forge)
    if (this.args.once || !this.remember('settings', now)) return false
    this.emit('settings', now)
    return true
  }

  async pollOnce(): Promise<number | null> {
    if (this.state.after) return this.follow()
    const shared = this.args.once ? null : this.sharedRead()
    const mark = shared && 'mark' in shared ? shared.mark : null
    if (this.attached && mark !== null && mark === this.mark && Math.abs(this.now() - this.readAt) < FULL_READ_S * 1000) {
      if (this.tellSettings()) this.save()
      await this.tellHandoffs(this.args.url)
      if (this.log.enabled(Level.Debug)) this.log.debug('poll skipped', { mark })
      return null
    }
    try {
      const started = performance.now()
      const snap = await this.forge.snapshot(this.n)
      if (this.log.enabled(Level.Debug)) this.log.debug('poll done', { ms: Math.round(performance.now() - started), sha: snap.sha, state: snap.state, mark })
      if (!this.attached) this.attach(snap)
      else this.noteMove(snap)
      this.tellSettings()
      const was = this.state.sha ?? null
      report(snap, this.state, this.me, this.args.stuckAfter, this, this.note)
      if (snap.state === 'open' && filled(was) && was !== snap.sha) await supersedeOlder(this.desk, prKey(this.forge, this.n), textIn(snap.sha, 'the head sha'), this.emit, this.log)
      this.save()
      await this.tellHandoffs(this.args.url)
      this.failures = 0
      this.mark = mark
      this.readAt = this.now()
      if (snap.state !== 'open') return await this.end(snap)
    } catch (err) {
      return this.failed(err)
    }
    return null
  }

  failed(err: unknown): number | null {
    this.mark = null
    if (err instanceof Unreachable) {
      this.log.warn('answer not read', { err: err.message })
      return null
    }
    if (err instanceof AuthError) {
      this.emit('auth', `${loginHint(this.forge.cli, this.forge.host)} (${err.message})`)
      this.log.error('token refused', errFields(err))
      return 2
    }
    if (!isRetryable(err)) throw err
    this.failures++
    pollFailed(this.emit, this.log, this.failures, this.errorAfter, err)
    return null
  }

  afterCx(): AfterCx {
    return { state: this.state, emit: this.emit, quiet: this.quiet, log: this.log, now: () => this.now(), stuckAfter: this.args.stuckAfter, desk: this.desk }
  }

  save(): void {
    if (this.path) savePrState(this.path, this.state)
  }

  afterMerge(a: After): string {
    return `${a.base} at ${a.sha} after the merge, polling every ${this.args.interval}s`
  }

  async follow(): Promise<number | null> {
    const a = afterOf(this.state)
    if (!this.attached && a) {
      const say = this.remember('watch', this.afterMerge(a)) ? this.emit : this.quiet
      say('watch', `resumed ${this.args.url}, merged, watching ${this.afterMerge(a)}`)
    }
    this.attached = true
    try {
      await askAgain(this.afterCx(), { url: this.args.url, branch: this.notes.branch ?? '' }, this.args.session ?? '')
      const wasHeld = await this.isRetryScheduled()
      await this.tellPipelines(this.pipelines)
      const isOver = await stepAfter(this.afterCx(), (sha, base) => this.mergeRun(sha, base), async () => wasHeld || (await this.isRetryScheduled()))
      this.isHeld = wasHeld
      this.failures = 0
      this.save()
      return isOver ? 0 : null
    } catch (err) {
      return this.failed(err)
    }
  }

  async mergeRun(sha: string, base: string): Promise<MergeRun> {
    const run = await this.forge.mergeRun(sha, base)
    const fresh = (run.pipelines ?? []).filter(key => !this.pipelines.has(key))
    for (const key of fresh) this.pipelines.add(key)
    await this.tellPipelines(fresh)
    return run
  }

  async tellPipelines(keys: Iterable<string>): Promise<void> {
    await Promise.all([...keys].map(key => tellOutcomes(this.desk, key, this.args.session ?? '', one => this.emit('approval', one.text))))
  }

  async isRetryScheduled(): Promise<boolean> {
    const found = await Promise.all([...this.pipelines].map(key => retryScheduled(this.desk, key, this.args.session ?? '', this.isHeld)))
    return found.includes(true)
  }

  async goesOn(snap: Snap): Promise<boolean> {
    if (!this.path || snap.state !== 'merged') return false
    const session = this.args.session ?? ''
    const pr = { url: this.args.url, branch: show(snap.branch), base: show(snap.base), sha: show(snap.merged_sha) }
    const isOn = await startAfter(this.afterCx(), pr, this.forge.cli === CLI.gh ? ForgeKind.Github : ForgeKind.Gitlab, session)
    if (!isOn) return false
    const a = afterOf(this.state)
    if (a) this.remember('watch', this.afterMerge(a))
    setNotes(notesPath(this.base, session), [`follows=${pr.sha}`])
    this.save()
    return true
  }

  async end(snap: Snap): Promise<number | null> {
    const expired = await withdrawn(this.desk, { what: 'everything', pr: prKey(this.forge, this.n) }, this.log)
    this.emit(show(snap.state), show(snap.url) + (snap.state === 'merged' ? await this.cleaned(show(snap.url)) : ''))
    if (await this.goesOn(snap)) return null
    this.log.info('watch ended', { state: snap.state, expired: expired.length })
    return 0
  }

  async cleaned(url: string): Promise<string> {
    if (!this.path) return ''
    const forge = this.forge.cli === CLI.gh ? 'gh' : 'gl'
    const pr = { forge, host: this.forge.host, repo: this.forge.project, number: this.n, url, head: '' } as const
    return cleanedWorktree({ pr, notesFile: notesPath(this.base, this.args.session ?? ''), note: this.note, log: this.log, git: this.deps.git })
  }

  async waitForApprovals(): Promise<void> {
    const interval = this.args.interval
    const sleep = this.deps.sleep ?? sleepS
    const tell: Tell = one => {
      this.emit('approval', one.text)
      if (one.follows === undefined) return
      answerAfter(this.afterCx(), one.follows)
      this.save()
    }
    for (let i = 0; i < Math.max(1, Math.floor(interval / APPROVAL_CHECK)); i++) {
      const settled = await tellOutcomes(this.desk, prKey(this.forge, this.n), this.args.session ?? '', tell)
      if (settled.some(one => one.ran || one.follows !== undefined)) {
        this.mark = null
        return
      }
      await sleep(Math.min(APPROVAL_CHECK, interval))
    }
  }
}

const settingsText = (forge: PrForge): string => babysitSettings(forge.cli === CLI.gh ? ForgeKind.Github : ForgeKind.Gitlab)

function spec(): Spec {
  const s = settings()
  const interval = s['prBabysit.interval']
  const stuck = s['prBabysit.stuckAfter']
  return {
    prog: COMMAND,
    description: 'Watch a GitHub or GitLab PR and print one line per event worth acting on. Given a pipeline link or host/project@ref instead, watch that pipeline (options: --until finished|fails, --forge github|gitlab, --interval, --session, --once).',
    positionals: [{ dest: 'url', help: 'PR URL, or a pipeline URL or host/project@ref' }],
    options: [
      { flags: ['-C'], dest: 'cwd', dflt: '.', help: 'local clone of the PR\'s repo (default: .)' },
      { flags: ['--interval'], dest: 'interval', int: true, dflt: interval, help: `seconds between polls (default ${interval}, from Settings)` },
      { flags: ['--stuck-after'], dest: 'stuck_after', int: true, dflt: stuck, help: `minutes a job may wait for a runner before [stuck] (default ${stuck}, from Settings)` },
      { flags: ['--session'], dest: 'session', help: 'babysit session id; reuse it on every re-arm (default: $CLAUDE_CODE_SESSION_ID; required unless --once)' },
      { flags: ['--once'], dest: 'once', kind: OptKind.Flag, help: 'poll once and print events; no lock, state not saved' },
      { flags: ['--set'], dest: 'set', kind: OptKind.Append, metavar: 'KEY=VALUE', help: 'save a fact for this session (lease_sha, worktree, clone, branch, remote, base, base_remote, cleanup, follows, options; empty VALUE clears it), print what is saved, and exit; repeatable' },
      { flags: ['--recall'], dest: 'recall', kind: OptKind.Flag, help: 'print what is saved for this session and the settings it goes by, and exit' },
    ],
  }
}

async function whoami(forge: PrForge, emit: Emit, onceOnly: boolean, sleep: Sleep): Promise<string> {
  try {
    return await firstCall(() => forge.me(), LOG, onceOnly ? [] : FIRST_CALL_WAITS, sleep)
  } catch (err) {
    if (err instanceof AuthError) {
      emit('auth', `${loginHint(forge.cli, forge.host)} (${err.message})`)
      throw new Exit(2)
    }
    if (err instanceof ApiError || isShape(err)) {
      emit('setup', `cannot reach ${forge.host} through ${forge.cli}: ${errorMessage(err)}`)
      throw new Exit(2)
    }
    throw err
  }
}

export async function main(argv: readonly string[], deps: PrDeps): Promise<number> {
  const emit = emitter(LOG, deps.write)
  const sleep = deps.sleep ?? sleepS
  const sp = spec()
  const parsed = parse(sp, argv)
  const args: PrArgs = {
    url: parsed.url as string,
    cwd: parsed.cwd as string,
    interval: parsed.interval as number,
    stuckAfter: parsed.stuck_after as number,
    session: sessionOr(parsed.session),
    once: parsed.once as boolean,
    set: parsed.set as string[] | null,
    isRecalling: parsed.recall as boolean,
  }
  if (!args.once && !args.session) throw fail(sp, '--session is required unless --once')
  try {
    const parsedUrl = deps.parseUrl ? deps.parseUrl(args.url) : prUrl(args.url)
    if (!parsedUrl) {
      emit('setup', `not a PR URL: ${args.url}`)
      return 2
    }
    const [forge, n] = parsedUrl
    if (args.set) {
      if (!args.session) throw fail(sp, '--set needs --session')
      let notes: Notes
      try {
        notes = setNotes(notesPath(prBase(forge, n), args.session), args.set)
      } catch (err) {
        if (err instanceof NotesError) throw fail(sp, err.message)
        throw err
      }
      emit('saved', showNotes(notes) || 'nothing')
      return 0
    }
    if (args.isRecalling) {
      emit('saved', showNotes(loadNotes(notesPath(prBase(forge, n), args.session ?? ''))) || 'nothing')
      emit('settings', settingsText(forge))
      return 0
    }
    if (!args.once && stoppedByUser([COMMAND, ...argv], LOG)) {
      await withdrawn(deps.desk ?? apiDesk, { what: 'follow', pr: prKey(forge, n) }, LOG)
      emit('unwatched', 'stopped by the user from Monitors; do not re-arm')
      return 0
    }
    const remote = deps.findRemote ? await deps.findRemote(forge, args.cwd) : await findRemote(forge, args.cwd)
    if (remote === null) {
      emit('setup', `${resolve(args.cwd)} has no git remote for ${forge.host}/${forge.project}. Run from a clone of that repo, or pass -C <path>.`)
      return 2
    }
    if (deps.preflight !== false) {
      const problem = forge.problem()
      if (problem) {
        emit('setup', problem)
        return 2
      }
    }
    const base = prBase(forge, n)
    const take = deps.takeLock ?? ((b: string, s: string) => takeLock(b, s, sleep))
    const lock = args.once ? null : await take(base, args.session ?? '')
    if (!args.once && !lock) {
      emit('busy', `${args.url} is already being babysat by another session`)
      return 2
    }
    try {
      const me = await whoami(forge, emit, args.once, sleep)
      const watch = new Watch(args, forge, n, base, remote, me, emit, deps)
      for (;;) {
        const code = await watch.pollOnce()
        if (code !== null) return code
        if (args.once) return 0
        await watch.waitForApprovals()
      }
    } finally {
      if (lock && typeof (lock as Partial<Held>).release === 'function') (lock as Held).release()
    }
  } catch (err) {
    if (err instanceof Exit) return err.code
    throw err
  }
}
