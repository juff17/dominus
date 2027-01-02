import { ApiError, AuthError, ForgeKind, forHost, loginHint, quote, splitUrl } from '../../../core/forge.ts'
import { isNumbered, isProject } from '../../../core/pr-label.ts'
import { Level, errorMessage, logger } from '../../../core/log.ts'
import { OptKind, type Spec, fail, parse } from '../../../agents/watching/args.ts'
import { sessionOr } from '../../../agents/watching/cli.ts'
import { type Forge, GitHub, GitLab, type Job, duration, progress, short, stages } from './forge.ts'
import { filled, items, need, opt, show, textIn } from '../../../agents/watching/reply.ts'
import { blockingOf, runsOf } from './pr-checks.ts'
import { type Emit, FIRST_CALL_WAITS, type Sleep, type State, type Write, cacheBase, emitter, firstCall, flat, isRetryable, isShape, isSystemError, loadState, lockHeld, once, pollFailed, saveState, sessionState as clearOthers, settings, sleepS, stateFiles, stoppedByUser, takeLock } from '../../../agents/watching/shared.ts'
import { pipelineKey } from './babysit.ts'
import { type Desk, apiDesk, leaveNote, retryScheduled, tellOutcomes, withdrawn } from './desk.ts'
import type { NoteMore } from '../../workspace/public.ts'

export const LOG = logger('watch_pipeline')
const COMMAND = 'dominus-watch-pr'
const INTERVAL = 30

export class SetupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SetupError'
  }
}

const make = (kind: ForgeKind, host: string, project: string): GitHub | GitLab => (kind === ForgeKind.Github ? new GitHub(host, project, LOG) : new GitLab(host, project, LOG))

type Target = [GitHub | GitLab, number | null, string | null]

export function parseTarget(input: string, kind?: ForgeKind | null): Target {
  const text = input.trim()
  const bare = text.includes('://') ? text : `https://${text}`
  const parts = splitUrl(bare)
  if (!parts?.[1] || /\s/.test(text)) throw new SetupError(`not a PR or pipeline URL, or host/project@ref: ${text}`)
  const [host, path] = parts

  const at = path.indexOf('@')
  if (at >= 0) {
    const project = path.slice(0, at).replace(/^\/+|\/+$/g, '')
    const ref = path.slice(at + 1)
    if (!project.includes('/') || !isProject(project) || !ref || project.includes('/-/')) throw new SetupError(`not a PR or pipeline URL, or host/project@ref: ${text}`)
    const which = kind ?? forHost(host)
    if (!which) throw new SetupError(`can't tell whether ${host} is GitHub or GitLab: give the pipeline's URL, or pass --forge github|gitlab`)
    return [make(which, host, project), null, ref]
  }
  const gh = /^(.+?)\/actions\/runs\/(\d+)(?:\/|$)/.exec(path)
  if (gh && isNumbered(gh[1], gh[2])) return [make(ForgeKind.Github, host, gh[1]), Number(gh[2]), null]
  const gl = /^(.+?)\/-\/pipelines\/(\d+)(?:\/|$)/.exec(path)
  if (gl && isNumbered(gl[1], gl[2])) return [make(ForgeKind.Gitlab, host, gl[1]), Number(gl[2]), null]
  throw new SetupError(`not a PR or pipeline URL, or host/project@ref: ${text}`)
}

async function resolveRef(forge: GitHub | GitLab, ref: string): Promise<unknown> {
  const found = forge instanceof GitHub ? await forge.latestRun(ref) : await forge.latestPipeline(ref)
  if (!filled(found)) throw new SetupError(`no pipeline on ${ref} in ${forge.host}/${forge.project}`)
  return need(found, 'id')
}

const GITHUB_RESULT: Record<string, string> = { success: 'passed', neutral: 'passed', skipped: 'skipped', cancelled: 'canceled' }
const GITLAB_RESULT: Record<string, string> = { success: 'passed', failed: 'failed', canceled: 'canceled', skipped: 'skipped' }
const lookup = (table: Record<string, string>, key: unknown): string | null => (typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : null)

type PipeSnap = { id: unknown; url: string; name: string; ref: string; sha: string; status: string; result: string | null; approval: boolean; jobs: Job[]; newer: string | null }

const MR_REF = /^refs\/merge-requests\/(\d+)\//

async function newerOnGitHub(forge: GitHub, run: unknown, sha: string): Promise<string | null> {
  const prs = items(opt(run, 'pull_requests', []) ?? [], 'pull_requests')
  const n = prs.length ? opt(prs[0], 'number') : null
  if (!filled(n)) return null
  const pr = await forge.api(`${forge.repo()}/pulls/${show(n)}`)
  if (need(pr, 'state') !== 'open') return null
  const head = show(need(need(pr, 'head'), 'sha'))
  return head && head !== sha ? `#${show(n)} is at ${short(head)} now` : null
}

async function newerOnGitLab(forge: GitLab, pid: unknown, ref: string, sha: string): Promise<string | null> {
  const isSameCommit = (of: unknown): boolean => sha !== '' && show(opt(of, 'sha')) === sha
  let iid: unknown = MR_REF.exec(ref)?.[1] ?? null
  if (!iid) {
    const mrs = items((await forge.api(`${forge.proj()}/merge_requests?state=opened&source_branch=${quote(ref)}&per_page=2`)) ?? [], 'MRs')
    if (mrs.length !== 1 || isSameCommit(mrs[0])) return null
    iid = need(mrs[0], 'iid')
  }
  const [latest] = items((await forge.api(`${forge.proj()}/merge_requests/${show(iid)}/pipelines?per_page=1`)) ?? [], 'pipelines')
  if (!latest || Number(need(latest, 'id')) <= Number(pid) || isSameCommit(latest)) return null
  return `!${show(iid)} has pipeline ${show(need(latest, 'id'))} at ${short(opt(latest, 'sha'))} now`
}

const PR_EVERY = 10

class PrLooks {
  private told: string | null = null
  private skipped = 0

  async newer({ result, approval, jobs }: Pick<PipeSnap, 'result' | 'approval' | 'jobs'>, ask: () => Promise<string | null>): Promise<string | null> {
    const waits = JSON.stringify([approval, ...jobs.filter(j => j.status === 'failed' || j.status === 'manual').map(j => `${show(j.id)} ${j.status}`).sort()])
    const isDue = result !== null ? this.skipped > 0 : waits !== this.told || this.skipped >= PR_EVERY - 1
    if (!isDue) {
      this.skipped++
      return null
    }
    const newer = await ask()
    this.told = waits
    this.skipped = 0
    return newer
  }
}

async function snapshot(forge: GitHub | GitLab, pid: unknown, prLooks: PrLooks): Promise<PipeSnap> {
  if (forge instanceof GitHub) {
    const r = await forge.workflowRun(pid)
    const waits = opt(r, 'conclusion') === 'action_required' || need(r, 'status') === 'action_required'
    const done = need(r, 'status') === 'completed' && !waits
    const url = show(need(r, 'html_url'))
    const name = show(opt(r, 'name') || opt(r, 'display_title') || `run ${show(pid)}`)
    const ref = show(opt(r, 'head_branch'))
    const sha = show(opt(r, 'head_sha'))
    const status = waits ? 'action required' : textIn(need(r, 'status'), 'status').replace(/_/g, ' ')
    const result = done ? (lookup(GITHUB_RESULT, opt(r, 'conclusion')) ?? 'failed') : null
    const jobs = await forge.runJobs(pid)
    const newer = await prLooks.newer({ result, approval: waits, jobs }, () => newerOnGitHub(forge, r, sha))
    return { id: pid, url, name, ref, sha, status, result, approval: waits, jobs, newer }
  }
  const p = await forge.pipeline(pid)
  const result = lookup(GITLAB_RESULT, need(p, 'status'))
  const url = show(need(p, 'web_url'))
  const name = show(opt(p, 'name') || `pipeline ${show(pid)}`)
  const ref = show(opt(p, 'ref'))
  const sha = show(opt(p, 'sha'))
  const status = textIn(need(p, 'status'), 'status').replace(/_/g, ' ')
  const jobs = await forge.pipelineJobs(pid)
  const newer = await prLooks.newer({ result, approval: false, jobs }, async () => (ref ? newerOnGitLab(forge, pid, ref, sha) : null))
  return { id: pid, url, name, ref, sha, status, result, approval: false, jobs, newer }
}

const titleOf = (forge: Pick<Forge, 'project'>, snap: PipeSnap): string => `${forge.project.split('/').pop() ?? ''} ${snap.ref || snap.name}`

type Note = (title: string, message: string, more?: NoteMore) => void

const resultKey = (snap: PipeSnap): string => `pipeline:${snap.result}:${runsOf(blockingOf(snap.jobs))}`

function isTold(snap: PipeSnap, { events }: State): boolean {
  const failed = blockingOf(snap.jobs).find(j => j.status === 'failed')
  return events.has('superseded') || (failed !== undefined && events.has(`stopped:${show(failed.id)}`)) || (snap.result !== null && events.has(resultKey(snap)))
}

function report(forge: GitHub | GitLab, snap: PipeSnap, state: State, until: string, isHeld: boolean, note: Note, emit: Emit): string | null {
  const groups = stages(snap.jobs)
  const tail = groups.length ? ` | ${progress(groups)}` : ''
  const first = !state.seen
  state.seen = true

  if (snap.newer) {
    if (once(state, 'superseded')) {
      emit('superseded', `a newer push replaced this pipeline (${snap.newer}), so the watch ends and its waiting approvals are withdrawn ${snap.url}${tail}`)
    }
    return 'superseded'
  }

  if (snap.approval && once(state, 'run:approval')) {
    const what = `workflow run "${flat(snap.name, 120)}" needs a maintainer's approval to run`
    emit('manual', `${what} id=run:${show(snap.id)} ${snap.url}${tail}`)
    note(titleOf(forge, snap), 'Workflow run needs approval to run', { detail: what, url: snap.url })
  }

  const finished = snap.result !== null
  for (const g of groups) {
    if (g.started && once(state, `stage:${g.name}:started`) && !(first || finished)) emit('stage', `${g.name} started | ${progress(groups, g.name)}`)
    if (g.done && once(state, `stage:${g.name}:done`) && !(first || finished)) emit('stage', `${g.name} ${g.status} | ${progress(groups, g.name)}`)
  }

  let stopOn: Job | null = null
  for (const j of snap.jobs) {
    let optional = j.allow_failure ? ' (allowed to fail)' : ''
    if (j.status === 'failed' && once(state, `${show(j.id)}:failed`)) emit('failed', `${j.name}${optional} id=${show(j.id)} ${j.url}${tail}`)
    if (j.status === 'failed' && !j.allow_failure && stopOn === null) stopOn = j
    if (j.status === 'manual' && once(state, `${show(j.id)}:manual`)) {
      const what = forge instanceof GitHub ? 'is waiting for a deployment approval' : 'is waiting for someone to run it'
      optional = j.allow_failure ? ' (optional)' : ''
      emit('manual', `${j.name}${optional} ${what} id=${show(j.id)} ${j.url}${tail}`)
      note(titleOf(forge, snap), `${j.job ?? ''} ${what}`, { detail: `${j.name}${optional} ${what}`, url: j.url })
    }
  }

  if (finished && !isHeld) {
    const counted = blockingOf(snap.jobs)
    if (once(state, resultKey(snap))) {
      const failed = counted.filter(j => j.status === 'failed').map(j => j.name)
      const detail = failed.length ? `, ${failed.length} of ${counted.length} jobs failed: ${failed.join(', ')}` : ''
      const summary = `${snap.result} "${flat(snap.name, 120)}" on ${snap.ref} at ${short(snap.sha)}${duration(snap.jobs)}${detail}`
      emit('pipeline', `${summary} ${snap.url}${tail}`)
      note(titleOf(forge, snap), `Pipeline ${snap.result}`, { detail: summary, url: snap.url })
    }
    return 'finished'
  }
  if (until === 'fails' && stopOn !== null) {
    if (once(state, `stopped:${show(stopOn.id)}`)) {
      emit('stopped', `${stopOn.name} failed, so the watch ends as asked (until it fails) id=${show(stopOn.id)} ${stopOn.url}${tail}`)
      note(titleOf(forge, snap), `Pipeline failing: ${stopOn.job ?? ''} failed`, { detail: `${stopOn.name} failed`, url: stopOn.url })
    }
    return 'stopped'
  }
  return null
}

export function basePath(forge: Pick<Forge, 'host' | 'project'>, pid: number | null, ref: string | null): string {
  const target = pid ? String(pid) : `@${ref}`
  return cacheBase('pr-babysit', `pipeline_${forge.host}_${forge.project}_${target}`, 'A-Za-z0-9_.@-')
}

const watching = (base: string, session: string): boolean => lockHeld(`${base}.${session}.lock`)

export function sessionState(base: string, session: string): string {
  const name = base.split('/').pop() ?? ''
  const live = stateFiles(base).filter(old => watching(base, (old.split('/').pop() ?? '').slice(name.length + 1, -'.json'.length)))
  return clearOthers(base, session, live)
}

type PipeArgs = { target: string; until: string; forge: ForgeKind | null; interval: number; session: string | null; once: boolean }

type PipeDeps = { write: Write; sleep?: Sleep; note?: Note; desk?: Desk }

class Poller {
  readonly args: PipeArgs
  readonly forge: GitHub | GitLab
  readonly path: string | null
  readonly state: State
  readonly log: typeof LOG
  failures = 0
  unreported = 0
  isHeld = false
  readonly errorAfter: number
  readonly emit: Emit
  readonly noteTo: Note
  readonly desk: Desk
  private prLooks = new PrLooks()

  constructor(args: PipeArgs, forge: GitHub | GitLab, path: string | null, emit: Emit, noteTo: Note, desk: Desk) {
    this.args = args
    this.forge = forge
    this.path = path
    this.emit = emit
    this.noteTo = noteTo
    this.desk = desk
    this.state = (path ? loadState(path) : null) ?? { events: new Set() }
    this.log = LOG.child({ target: args.target, session: args.session ?? undefined })
    this.errorAfter = Math.ceil(settings()['prBabysit.errorAfter'])
  }

  async firstPoll(pid: number | null, ref: string | null): Promise<PipeSnap> {
    if (!filled(this.state.pipeline)) this.state.pipeline = pid || (await resolveRef(this.forge, ref ?? ''))
    const snap = await snapshot(this.forge, this.state.pipeline, this.prLooks)
    if (!ref || !isTold(snap, this.state)) return snap
    const newest = await resolveRef(this.forge, ref)
    if (show(newest) === show(this.state.pipeline)) return snap
    this.state.events.clear()
    delete this.state.seen
    this.state.pipeline = newest
    this.prLooks = new PrLooks()
    return snapshot(this.forge, newest, this.prLooks)
  }

  attached(snap: PipeSnap, resumed: boolean): void {
    const groups = stages(snap.jobs)
    this.emit(
      'watch',
      `${resumed ? 'resumed' : 'attached'} ${snap.url} "${flat(snap.name, 80)}" on ${snap.ref} at ${short(snap.sha)}, ${snap.status}, until it ${this.args.until === 'fails' ? 'fails' : 'finishes'}, polling every ${this.args.interval}s${groups.length ? ` | ${progress(groups)}` : ''}`,
    )
    this.log.info('watch started', { pipeline: this.state.pipeline, until: this.args.until, interval: this.args.interval, once: this.args.once })
  }

  key(): string {
    return pipelineKey(this.forge, show(this.state.pipeline))
  }

  async hear(): Promise<void> {
    if (this.args.once) return
    const session = this.args.session ?? ''
    this.isHeld = await retryScheduled(this.desk, this.key(), session, this.isHeld)
    await tellOutcomes(this.desk, this.key(), session, one => this.emit('approval', one.text))
  }

  async withdraw(): Promise<void> {
    const gone = await withdrawn(this.desk, { what: 'everything', pr: this.key() }, this.log)
    if (gone.length) this.log.info('proposals superseded', { pipeline: this.state.pipeline, gone: gone.length })
  }

  note(title: string, message: string, more?: NoteMore): void {
    if (!this.args.once) this.noteTo(title, message, more)
  }

  tell(snap: PipeSnap): string | null {
    try {
      const over = report(this.forge, snap, this.state, this.args.until, this.isHeld, (t, m, more) => this.note(t, m, more), this.emit)
      if (this.path) saveState(this.path, this.state)
      this.unreported = 0
      return over
    } catch (err) {
      if (!(isSystemError(err) || isShape(err))) throw err
      this.unreported++
      pollFailed(this.emit, this.log, this.unreported, this.errorAfter, err, 'report failed')
      return null
    }
  }

  async poll(): Promise<PipeSnap | null> {
    try {
      const started = performance.now()
      const snap = await snapshot(this.forge, this.state.pipeline, this.prLooks)
      this.failures = 0
      if (this.log.enabled(Level.Debug)) this.log.debug('poll done', { ms: Math.round(performance.now() - started), status: snap.status })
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
    description: 'Watch one GitHub Actions workflow run or GitLab pipeline with no PR, and print one line per change.',
    positionals: [{ dest: 'target', help: 'pipeline URL, or host/project@ref' }],
    options: [
      { flags: ['-C'], dest: 'cwd', dflt: '.', help: 'local clone (not needed to watch a pipeline)' },
      { flags: ['--until'], dest: 'until', choices: ['finished', 'fails'], dflt: 'finished', help: 'stop when the pipeline finishes (default), or at the first failed job' },
      { flags: ['--forge'], dest: 'forge', choices: ['github', 'gitlab'], help: 'which host a self-managed name in host/project@ref is' },
      { flags: ['--interval'], dest: 'interval', int: true, dflt: INTERVAL, help: `seconds between polls (default ${INTERVAL})` },
      { flags: ['--session'], dest: 'session', help: 'watch session id; reuse it on every re-arm (default: $CLAUDE_CODE_SESSION_ID; required unless --once)' },
      { flags: ['--once'], dest: 'once', kind: OptKind.Flag, help: 'poll once and print events; no lock, state not saved, no notes' },
    ],
  }
}

const VALUED = new Set(['-C', '--interval', '--stuck-after', '--session', '--set', '--until', '--forge'])
const PR_LIKE = /\/pulls?(?:\/|$)|\/merge_requests(?:\/|$)/

export function isPipelineTarget(argv: readonly string[]): boolean {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (VALUED.has(a)) i++
    else if (!a.startsWith('-')) return !PR_LIKE.test(a)
  }
  return false
}

export async function main(argv: readonly string[], deps: PipeDeps): Promise<number> {
  const emit = emitter(LOG, deps.write)
  const sleep = deps.sleep ?? sleepS
  const desk = deps.desk ?? apiDesk
  const noteTo: Note = deps.note ?? ((t, m, more) => leaveNote(desk, t, m, LOG, more))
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

  const giveUp = (tag: string, msg: string): number => {
    emit(tag, msg)
    if (!args.once) noteTo(`pr-babysit ${args.target}`, `Watch stopped: ${msg}`)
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
    const poller = new Poller(args, forge, path, emit, noteTo, desk)
    const saved = poller.state.pipeline
    let snap: PipeSnap | null
    try {
      snap = await firstCall(() => poller.firstPoll(pid, ref), poller.log, args.once ? [] : FIRST_CALL_WAITS, sleep)
    } catch (err) {
      if (err instanceof SetupError) return giveUp('setup', err.message)
      if (err instanceof AuthError) return giveUp('auth', `${loginHint(forge.cli, forge.host)} (${err.message})`)
      if (err instanceof ApiError || isShape(err)) {
        poller.log.error('first poll failed', { err: errorMessage(err) })
        return giveUp('setup', `cannot read the pipeline on ${forge.host} through ${forge.cli}: ${errorMessage(err)}`)
      }
      throw err
    }
    poller.attached(snap, filled(saved) && show(saved) === show(poller.state.pipeline))
    await poller.hear()
    for (;;) {
      const over = snap !== null ? poller.tell(snap) : null
      if (over) {
        if (over === 'superseded' && !args.once) await poller.withdraw()
        poller.log.info('watch ended', { why: over, result: snap?.result })
        return 0
      }
      if (args.once) return 0
      await sleep(args.interval)
      await poller.hear()
      try {
        snap = await poller.poll()
      } catch (err) {
        if (!(err instanceof AuthError)) throw err
        poller.log.error('token refused', { err: errorMessage(err) })
        return giveUp('auth', `${loginHint(forge.cli, forge.host)} (${err.message})`)
      }
    }
  }

  if (args.once) return watch(null)
  const base = basePath(forge, pid, ref)
  const lock = takeLock(`${base}.${args.session}.lock`)
  if (!lock) {
    emit('busy', `${args.target} is already being watched by session ${args.session}`)
    return 2
  }
  try {
    return await watch(sessionState(base, args.session ?? ''))
  } finally {
    lock.release()
  }
}
