// dominus-watch-pipeline: watch one GitHub Actions workflow run or GitLab
// pipeline and print one line per change, until it finishes (or, with
// --until fails, until a job fails), for pipeline-watch.
//
// The target is a pipeline URL
//   https://github.com/<owner>/<repo>/actions/runs/<id>
//   https://<gitlab host>/<group>/<project>/-/pipelines/<id>
// or <host>/<project>@<ref>: the newest pipeline on that branch (or tag, or
// full commit sha on GitHub) when the watch starts. A re-arm keeps watching
// that same pipeline, not a newer one.
//
// Read-only: it never runs, retries, cancels or approves anything. What has
// been told is kept in a cache file per session, so re-arming never repeats
// an event.
//
// Events: [watch] [setup] [auth] [busy] [error] [stage] [failed] [manual]
//         [pipeline] [stopped] [unwatched]
//
// [stage], [failed], [manual] and [pipeline] end with "| <progress>". A
// [manual] wait, a finished pipeline, and the failure that ends an --until
// fails watch also put a Needs-you note in the Agents tray.

import { logger } from '../../core/log.ts'
import { type Spec, fail, parse } from './args.ts'
import { cli, sessionOr } from './cli.ts'
import { ApiError, AuthError, type Forge, type ForgeKind, GitHub, GitLab, type Job, TimeoutExpired, duration, forHost, progress, splitUrl, stages } from './forge.ts'
import { PyError, WHITESPACE, asStr, errFields, get, head, isOsError, item, or, pyMessage, pyStr, pyStrip, truthy } from './py.ts'
import {
  type Emit,
  FIRST_CALL_WAITS,
  type Sleep,
  type State,
  type Write,
  cacheBase,
  emitter,
  firstCall,
  flat,
  isRetryable,
  isShape,
  loadState,
  lockHeld,
  once,
  pollFailed,
  saveState,
  sessionState as clearOthers,
  settings,
  sleepS,
  stateFiles,
  stoppedByUser,
  takeLock,
  trayNote,
} from './shared.ts'

export const LOG = logger('watch_pipeline')
export const COMMAND = 'dominus-watch-pipeline'
export const INTERVAL = 30

export class SetupError extends PyError {
  constructor(message: string) {
    super('SetupError', message)
  }
}

const make = (kind: ForgeKind, host: string, project: string): GitHub | GitLab => (kind === 'github' ? new GitHub(host, project, LOG) : new GitLab(host, project, LOG))

export type Target = [GitHub | GitLab, number | null, string | null]

// [forge, pipeline id or null, ref or null] for a pipeline URL or
// host/project@ref. `kind` says which host a self-managed name is, when the
// name doesn't.
export function parseTarget(input: string, kind?: ForgeKind | null): Target {
  const text = pyStrip(input)
  const bare = text.includes('://') ? text : `https://${text}`
  const parts = splitUrl(bare)
  if (!parts?.[1] || WHITESPACE.test(text)) throw new SetupError(`not a pipeline URL or host/project@ref: ${text}`)
  const [host, path] = parts

  const at = path.indexOf('@')
  if (at >= 0) {
    const project = path.slice(0, at).replace(/^\/+|\/+$/g, '')
    const ref = path.slice(at + 1)
    if (!project.includes('/') || !ref || project.includes('/-/')) throw new SetupError(`not a pipeline URL or host/project@ref: ${text}`)
    const which = kind ?? forHost(host)
    if (!which) throw new SetupError(`can't tell whether ${host} is GitHub or GitLab: give the pipeline's URL, or pass --forge github|gitlab`)
    return [make(which, host, project), null, ref]
  }
  const gh = /^(.+?)\/actions\/runs\/(\d+)(?:\/|$)/.exec(path)
  if (gh) return [make('github', host, gh[1]), Number(gh[2]), null]
  const gl = /^(.+?)\/-\/pipelines\/(\d+)(?:\/|$)/.exec(path)
  if (gl) return [make('gitlab', host, gl[1]), Number(gl[2]), null]
  if (/\/pull\/\d+|\/-\/merge_requests\/\d+/.test(path)) throw new SetupError(`${text} is a PR or MR, not a pipeline: watch it with /pr-babysit, or give its pipeline's URL`)
  throw new SetupError(`not a pipeline URL or host/project@ref: ${text}`)
}

async function resolveRef(forge: GitHub | GitLab, ref: string): Promise<unknown> {
  const found = forge instanceof GitHub ? await forge.latestRun(ref) : await forge.latestPipeline(ref)
  if (!truthy(found)) throw new SetupError(`no pipeline on ${ref} in ${forge.host}/${forge.project}`)
  return item(found, 'id')
}

// A finished pipeline's result, in the words the events use.
const GITHUB_RESULT: Record<string, string> = { success: 'passed', neutral: 'passed', skipped: 'skipped', cancelled: 'canceled' }
const GITLAB_RESULT: Record<string, string> = { success: 'passed', failed: 'failed', canceled: 'canceled', skipped: 'skipped' }
const lookup = (table: Record<string, string>, key: unknown): string | null => (typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : null)

export type PipeSnap = { id: unknown; url: unknown; name: unknown; ref: unknown; sha: unknown; status: string; result: string | null; approval: boolean; jobs: Job[] }

// The pipeline and its jobs, the same shape from either host.
export async function snapshot(forge: GitHub | GitLab, pid: unknown): Promise<PipeSnap> {
  if (forge instanceof GitHub) {
    const r = await forge.workflowRun(pid)
    // A first-time contributor's run waits for a maintainer before any job
    // starts. GitHub says so in its conclusion, the status being completed:
    // it isn't over, nor failed.
    const waits = get(r, 'conclusion') === 'action_required' || item(r, 'status') === 'action_required'
    const done = item(r, 'status') === 'completed' && !waits
    const url = item(r, 'html_url')
    const name = or(or(get(r, 'name'), get(r, 'display_title')), `run ${pyStr(pid)}`)
    const ref = or(get(r, 'head_branch'), '')
    const sha = or(get(r, 'head_sha'), '')
    const status = waits ? 'action required' : asStr(item(r, 'status'), 'replace').replace(/_/g, ' ')
    const result = done ? (lookup(GITHUB_RESULT, get(r, 'conclusion')) ?? 'failed') : null
    return { id: pid, url, name, ref, sha, status, result, approval: waits, jobs: await forge.runJobs(pid) }
  }
  const p = await forge.pipeline(pid)
  const result = lookup(GITLAB_RESULT, item(p, 'status'))
  const url = item(p, 'web_url')
  const name = or(get(p, 'name'), `pipeline ${pyStr(pid)}`)
  const ref = or(get(p, 'ref'), '')
  const sha = or(get(p, 'sha'), '')
  const status = asStr(item(p, 'status'), 'replace').replace(/_/g, ' ')
  return { id: pid, url, name, ref, sha, status, result, approval: false, jobs: await forge.pipelineJobs(pid) }
}

const titleOf = (forge: Pick<Forge, 'project'>, snap: PipeSnap): string => `${forge.project.split('/').pop() ?? ''} ${pyStr(or(snap.ref, snap.name))}`

export type Note = (title: string, message: string) => void

// Prints what is new since the last poll. Returns why the watch is over
// ("finished" or "stopped"), or null to go on.
export function report(forge: GitHub | GitLab, snap: PipeSnap, state: State, until: string, note: Note, emit: Emit): string | null {
  const groups = stages(snap.jobs)
  const tail = groups.length ? ` | ${progress(groups)}` : ''
  // Stages that started or finished before this session first looked are
  // not news. The [watch] line's progress already shows them.
  const first = !truthy(state.seen)
  state.seen = true

  if (snap.approval && once(state, 'run:approval')) {
    emit('manual', `workflow run "${flat(snap.name, 120)}" needs a maintainer's approval to run id=run:${pyStr(snap.id)} ${pyStr(snap.url)}${tail}`)
    note(titleOf(forge, snap), 'Workflow run needs approval to run')
  }

  const finished = snap.result !== null
  for (const g of groups) {
    if (g.started && once(state, `stage:${pyStr(g.name)}:started`) && !(first || finished)) emit('stage', `${pyStr(g.name)} started | ${progress(groups, g.name)}`)
    if (g.done && once(state, `stage:${pyStr(g.name)}:done`) && !(first || finished)) emit('stage', `${pyStr(g.name)} ${g.status} | ${progress(groups, g.name)}`)
  }

  let stopOn: Job | null = null
  for (const j of snap.jobs) {
    let optional = truthy(j.allow_failure) ? ' (allowed to fail)' : ''
    if (j.status === 'failed' && once(state, `${pyStr(j.id)}:failed`)) emit('failed', `${pyStr(j.name)}${optional} id=${pyStr(j.id)} ${pyStr(j.url)}${tail}`)
    if (j.status === 'failed' && !truthy(j.allow_failure) && stopOn === null) stopOn = j
    if (j.status === 'manual' && once(state, `${pyStr(j.id)}:manual`)) {
      const what = forge instanceof GitHub ? 'is waiting for a deployment approval' : 'is waiting for someone to run it'
      optional = truthy(j.allow_failure) ? ' (optional)' : ''
      emit('manual', `${pyStr(j.name)}${optional} ${what} id=${pyStr(j.id)} ${pyStr(j.url)}${tail}`)
      note(titleOf(forge, snap), `${pyStr(j.job)} ${what}`)
    }
  }

  if (finished) {
    if (once(state, `pipeline:${snap.result}`)) {
      const counted = snap.jobs.filter(j => !truthy(j.allow_failure))
      const failed = counted.filter(j => j.status === 'failed').map(j => pyStr(j.name))
      const detail = failed.length ? `, ${failed.length} of ${counted.length} jobs failed: ${failed.join(', ')}` : ''
      emit('pipeline', `${snap.result} "${flat(snap.name, 120)}" on ${pyStr(snap.ref)} at ${head(snap.sha, 8)}${duration(snap.jobs)}${detail} ${pyStr(snap.url)}${tail}`)
      note(titleOf(forge, snap), `Pipeline ${snap.result}`)
    }
    return 'finished'
  }
  if (until === 'fails' && stopOn !== null) {
    if (once(state, 'stopped')) {
      emit('stopped', `${pyStr(stopOn.name)} failed, so the watch ends as asked (until it fails) id=${pyStr(stopOn.id)} ${pyStr(stopOn.url)}${tail}`)
      note(titleOf(forge, snap), `Pipeline failing: ${pyStr(stopOn.job)} failed`)
    }
    return 'stopped'
  }
  return null
}

// ------------------------------------------------------------ state

export function basePath(forge: Pick<Forge, 'host' | 'project'>, pid: number | null, ref: string | null): string {
  const target = pid ? String(pid) : `@${ref}`
  return cacheBase('pipeline-watch', `${forge.host}_${forge.project}_${target}`, 'A-Za-z0-9_.@-')
}

// Whether a watcher holds `session`'s lock on the target right now. The lock
// file of a watcher that has gone is left where it is: each watcher removes
// its own as it ends.
export const watching = (base: string, session: string): boolean => lockHeld(`${base}.${session}.lock`)

// The state file for this session. Other sessions' files for the same target
// go, so a new session starts clean, but not those of a session still
// watching it: the lock is per session, so two may watch at once.
export function sessionState(base: string, session: string): string {
  const name = base.split('/').pop() ?? ''
  const live = stateFiles(base).filter(old => watching(base, (old.split('/').pop() ?? '').slice(name.length + 1, -'.json'.length)))
  return clearOthers(base, session, live)
}

// ------------------------------------------------------------ the watch

type PipeArgs = { target: string; until: string; forge: ForgeKind | null; interval: number; session: string | null; once: boolean }

export type PipeDeps = { write: Write; sleep?: Sleep; note?: Note }

class Poller {
  readonly args: PipeArgs
  readonly forge: GitHub | GitLab
  readonly path: string | null
  readonly state: State
  readonly log: typeof LOG
  failures = 0
  unreported = 0
  readonly errorAfter: number
  readonly emit: Emit
  readonly noteTo: Note

  constructor(args: PipeArgs, forge: GitHub | GitLab, path: string | null, emit: Emit, noteTo: Note) {
    this.args = args
    this.forge = forge
    this.path = path
    this.emit = emit
    this.noteTo = noteTo
    this.state = (path ? loadState(path) : null) ?? { events: new Set() }
    this.log = LOG.child({ target: args.target, session: args.session ?? undefined })
    // Failed polls in a row before [error]. This reads pr-babysit's "Warn
    // after failed checks" on purpose: Settings has no pipeline-watch
    // section, so one value serves both watchers. A fraction means the next
    // whole poll.
    this.errorAfter = Math.ceil(settings()['prBabysit.errorAfter'])
  }

  // The pipeline this session watches, found once and kept, so a re-arm
  // keeps watching it rather than a newer one, and its first snapshot.
  async firstPoll(pid: number | null, ref: string | null): Promise<PipeSnap> {
    if (!truthy(this.state.pipeline)) this.state.pipeline = pid || (await resolveRef(this.forge, ref ?? ''))
    return snapshot(this.forge, this.state.pipeline)
  }

  attached(snap: PipeSnap, resumed: boolean): void {
    const groups = stages(snap.jobs)
    this.emit(
      'watch',
      `${resumed ? 'resumed' : 'attached'} ${pyStr(snap.url)} "${flat(snap.name, 80)}" on ${pyStr(snap.ref)} at ${head(snap.sha, 8)}, ${snap.status}, until it ${this.args.until === 'fails' ? 'fails' : 'finishes'}, polling every ${this.args.interval}s${groups.length ? ` | ${progress(groups)}` : ''}`,
    )
    this.log.info('watch started', { pipeline: this.state.pipeline, until: this.args.until, interval: this.args.interval, once: this.args.once })
  }

  note(title: string, message: string): void {
    if (!this.args.once) this.noteTo(title, message)
  }

  // Tells what is new and saves the state. Why the watch is over, or null.
  tell(snap: PipeSnap): string | null {
    try {
      const over = report(this.forge, snap, this.state, this.args.until, (t, m) => this.note(t, m), this.emit)
      if (this.path) saveState(this.path, this.state)
      this.unreported = 0
      return over
    } catch (err) {
      // A job of an unexpected shape, or a state file that can't be
      // written, is tried again next poll, and told as [error] when it keeps
      // failing.
      if (!(isOsError(err) || isShape(err))) throw err
      this.unreported++
      pollFailed(this.emit, this.log, this.unreported, this.errorAfter, err, 'report failed')
      return null
    }
  }

  // The next snapshot, or null when the poll failed and will be tried again.
  // A refused login is thrown: retrying can't fix it.
  async poll(): Promise<PipeSnap | null> {
    try {
      const started = performance.now()
      const snap = await snapshot(this.forge, this.state.pipeline)
      this.failures = 0
      if (this.log.enabled('debug')) this.log.debug('poll done', { ms: Math.round(performance.now() - started), status: snap.status })
      return snap
    } catch (err) {
      if (err instanceof AuthError || !isRetryable(err)) throw err
      this.failures++
      pollFailed(this.emit, this.log, this.failures, this.errorAfter, err)
      return null
    }
  }
}

function spec(): Spec {
  return {
    prog: COMMAND,
    description: 'Watch one GitHub Actions workflow run or GitLab pipeline and print one line per change.',
    positionals: [{ dest: 'target', help: 'pipeline URL, or host/project@ref' }],
    options: [
      { flags: ['--until'], dest: 'until', choices: ['finished', 'fails'], dflt: 'finished', help: 'stop when the pipeline finishes (default), or at the first failed job' },
      { flags: ['--forge'], dest: 'forge', choices: ['github', 'gitlab'], help: 'which host a self-managed name in host/project@ref is' },
      { flags: ['--interval'], dest: 'interval', int: true, dflt: INTERVAL, help: `seconds between polls (default ${INTERVAL})` },
      { flags: ['--session'], dest: 'session', help: 'watch session id; reuse it on every re-arm (default: $CLAUDE_CODE_SESSION_ID; required unless --once)' },
      { flags: ['--once'], dest: 'once', kind: 'flag', help: 'poll once and print events; no lock, state not saved, no notes' },
    ],
  }
}

export async function main(argv: readonly string[], deps: PipeDeps): Promise<number> {
  const emit = emitter(LOG, deps.write)
  const sleep = deps.sleep ?? sleepS
  const noteTo: Note = deps.note ?? ((t, m) => void trayNote(t, m, LOG))
  const sp = spec()
  const p = parse(sp, argv)
  const args: PipeArgs = {
    target: p.target as string,
    until: p.until as string,
    forge: (p.forge as ForgeKind | null) ?? null,
    interval: p.interval as number,
    session: sessionOr(p.session),
    once: p.once as boolean,
  }
  if (!args.once && !args.session) throw fail(sp, '--session is required unless --once')
  if (args.interval < 5) throw fail(sp, '--interval must be at least 5 seconds')
  if (!args.once && stoppedByUser([COMMAND, ...argv], LOG)) {
    emit('unwatched', 'stopped by the user from Monitors; do not re-arm')
    return 0
  }

  // The [setup] or [auth] line the watch ends on. A watch with a session may
  // have been started from the Monitors popup with nobody reading the chat,
  // so it also leaves a note in the Agents tray.
  const giveUp = (tag: string, msg: string): number => {
    emit(tag, msg)
    if (!args.once) noteTo(`pipeline-watch ${args.target}`, `Watch stopped: ${msg}`)
    return 2
  }

  let target: Target
  try {
    target = parseTarget(args.target, args.forge)
  } catch (err) {
    if (err instanceof SetupError) return giveUp('setup', err.message)
    throw err
  }
  const [forge, pid, ref] = target
  const problem = forge.problem()
  if (problem) return giveUp('setup', problem)

  const watch = async (path: string | null): Promise<number> => {
    const poller = new Poller(args, forge, path, emit, noteTo)
    const resumed = truthy(poller.state.pipeline)
    let snap: PipeSnap | null
    try {
      // A network blip at a re-arm is waited out, not told as [setup].
      snap = await firstCall(() => poller.firstPoll(pid, ref), poller.log, args.once ? [] : FIRST_CALL_WAITS, sleep)
    } catch (err) {
      if (err instanceof SetupError) return giveUp('setup', err.message)
      if (err instanceof AuthError) return giveUp('auth', `${forge.loginHint()} (${err.message})`)
      if (err instanceof ApiError || err instanceof TimeoutExpired || (isShape(err) && !(err instanceof PyError && err.type === 'IndexError'))) {
        poller.log.error('first poll failed', errFields(err))
        return giveUp('setup', `cannot read the pipeline on ${forge.host} through ${forge.cli}: ${pyMessage(err)}`)
      }
      throw err
    }
    poller.attached(snap, resumed)
    for (;;) {
      const over = snap !== null ? poller.tell(snap) : null
      if (over) {
        poller.log.info('watch ended', { why: over, result: snap?.result })
        return 0
      }
      if (args.once) return 0
      await sleep(args.interval)
      try {
        snap = await poller.poll()
      } catch (err) {
        if (!(err instanceof AuthError)) throw err
        poller.log.error('token refused', errFields(err))
        return giveUp('auth', `${forge.loginHint()} (${err.message})`)
      }
    }
  }

  if (args.once) return watch(null)
  const base = basePath(forge, pid, ref)
  // One watcher per session, so a re-arm that overlaps the old one can't
  // tell an event twice.
  const lock = takeLock(`${base}.${args.session}.lock`)
  if (!lock) {
    emit('busy', `${args.target} is already being watched by session ${args.session}`)
    return 2
  }
  try {
    return await watch(sessionState(base, args.session ?? ''))
  } finally {
    // Removed while still held, so no other session needs to.
    lock.release()
  }
}

if (import.meta.main) await cli(LOG, (argv, write) => main(argv, { write }), process.argv.slice(2))
