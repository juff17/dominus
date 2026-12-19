import { resolve } from 'node:path'

import { ApiError, AuthError, CLI, ForgeKind, loginHint, parsePrUrl, quote } from '../../core/forge.ts'
import { Level, errorMessage, logger } from '../../core/log.ts'
import { OptKind, type Spec, fail, parse } from './args.ts'
import { type Notes, NotesError, type Outcome, type Tell, dropFollow, expire, loadNotes, notesPath, outcomes, prBase, prKey, setNotes, showNotes } from './babysit.ts'
import { sessionOr } from './cli.ts'
import { type Forge, GitHub, GitLab, type Job, JobState, type Make, ageMinutes, forgeFor } from './forge.ts'
import { ShapeError, filled, items, need, opt, parseJson, show, textIn } from './reply.ts'
import { type Shared, cachedHosts, sharedMark } from './shared-read.ts'
import type { HostResult } from '../monitors/forge.ts'
import type { Git } from '../merge-cleanup.ts'
import { type AfterCx, type Ask, type MergeRun, afterOf, answerAfter, askToFollow, startAfter, stepAfter } from './pr-after.ts'
import { reportChecks } from './pr-checks.ts'
import { cleanedWorktree } from './pr-cleanup.ts'
import { findRemote } from './pr-remote.ts'
import { supersedeOlder, tellHandoffs } from './pr-pushes.ts'
import { takeLock } from './pr-lock.ts'

export { isWatcher, takeLock } from './pr-lock.ts'
export { findRemote } from './pr-remote.ts'
import { babysitSettings } from './pr-settings.ts'
import {
  type Emit,
  Exit,
  FIRST_CALL_WAITS,
  type Held,
  type Sleep,
  type State,
  type Write,
  emitter,
  errFields,
  firstCall,
  flat,
  isRetryable,
  isShape,
  isSystemError,
  loadState,
  once,
  pollFailed,
  saveState,
  sessionState,
  settings,
  sleepS,
  stoppedByUser,
  trayNote,
} from './shared.ts'

export const LOG = logger('watch_pr')
const COMMAND = 'dominus-watch-pr'

export type Comment = { id: unknown; author: unknown; where: unknown; body: unknown; url: unknown; resolved: unknown; thread?: unknown }
export type Review = { id: unknown; author: unknown; state: unknown; url: unknown }
export type Snap = {
  state: unknown
  url: unknown
  title: unknown
  branch: unknown
  base: unknown
  sha: unknown
  fork: unknown
  checks: Job[]
  comments: Comment[]
  reviews: Review[]
  conflict?: unknown
  needs_rebase?: unknown
  behind?: unknown
  runs_open?: unknown
  merged_sha?: unknown
}

export type PrForge = Pick<Forge, 'host' | 'project' | 'cli' | 'problem'> & {
  me(): Promise<string>
  snapshot(n: number): Promise<Snap>
  mergeRun(sha: string, base: string): Promise<MergeRun>
}

const branchPath = (ref: unknown): string => quote(textIn(ref, 'the base branch')).replace(/%2F/g, '/')

export class PrGitHub extends GitHub {
  runsOpen = false

  async snapshot(n: number): Promise<Snap> {
    const pr = await this.api(`${this.repo()}/pulls/${n}`)
    const head = need(pr, 'head')
    const sha = need(head, 'sha')
    const snap: Snap = {
      state: filled(opt(pr, 'merged')) ? 'merged' : need(pr, 'state') === 'closed' ? 'closed' : 'open',
      url: need(pr, 'html_url'),
      title: need(pr, 'title'),
      branch: need(head, 'ref'),
      base: need(need(pr, 'base'), 'ref'),
      sha,
      fork: opt(opt(head, 'repo', {}), 'full_name') !== need(need(need(pr, 'base'), 'repo'), 'full_name'),
      checks: [],
      comments: [],
      reviews: [],
    }
    if (snap.state !== 'open') return { ...snap, merged_sha: opt(pr, 'merge_commit_sha') }

    const ms = opt(pr, 'mergeable_state')
    const known = opt(pr, 'mergeable') !== null && ms !== 'unknown'
    snap.conflict = known ? ms === 'dirty' : null
    snap.needs_rebase = known ? ms === 'behind' : null
    const cmp = await this.api(`${this.repo()}/compare/${branchPath(snap.base)}...${show(sha)}`)
    snap.behind = opt(cmp, 'behind_by', 0)

    snap.checks = await this.checks(sha)
    snap.runs_open = this.runsOpen
    const threads = await this.threadComments(n)
    const [conversation, reviews] = await this.conversation(n)
    snap.reviews = reviews
    snap.comments = [...threads, ...conversation]
    return snap
  }

  async checks(sha: unknown): Promise<Job[]> {
    const checks = (await this.pages(`${this.repo()}/commits/${show(sha)}/check-runs`, 'check_runs')).map(c => this.check(c))
    const path = `${this.repo()}/commits/${show(sha)}/status`
    const combined = await this.api(path)
    let statuses = items(opt(combined, 'statuses', []), 'statuses')
    const total = opt(combined, 'total_count', 0)
    if (typeof total !== 'number') throw new ShapeError(`total_count is ${JSON.stringify(total)}, not a number`)
    if (total > statuses.length) statuses = await this.pages(path, 'statuses')
    for (const s of statuses) {
      const raw = need(s, 'state')
      const state = raw === 'success' ? 'success' : raw === 'pending' ? 'pending' : 'failed'
      const context = show(need(s, 'context'))
      const id = opt(s, 'id')
      checks.push({
        id: `status:${context}`,
        run: filled(id) ? show(id) : '',
        name: context,
        group: context,
        job: context,
        status: state,
        url: show(opt(s, 'target_url', '')),
        waited: state === JobState.Pending ? ageMinutes(opt(s, 'created_at')) : 0,
        started: opt(s, 'created_at'),
        finished: state !== JobState.Pending ? opt(s, 'updated_at') : null,
        allow_failure: false,
      })
    }
    const runs = items(opt(await this.api(`${this.repo()}/actions/runs?head_sha=${show(sha)}&per_page=100`), 'workflow_runs', []), 'workflow_runs')
    this.runsOpen = runs.some(r => !['completed', 'action_required'].includes(opt(r, 'status') as string))
    for (const r of runs) {
      if (opt(r, 'conclusion') === 'action_required' || need(r, 'status') === 'action_required') {
        checks.push({ id: `run:${show(need(r, 'id'))}`, name: `workflow ${show(need(r, 'name'))} (action required)`, status: 'manual', url: show(need(r, 'html_url')), waited: 0, allow_failure: false })
      }
    }
    return checks
  }

  async mergeRun(sha: string): Promise<MergeRun> {
    const checks = await this.checks(sha)
    return { checks, runs_open: this.runsOpen, url: '' }
  }

  async threadComments(n: number): Promise<Comment[]> {
    const comments: Comment[] = []
    for (const t of await this.reviewThreads(n)) {
      const line = opt(t, 'line') || opt(t, 'originalLine')
      for (const c of items(need(need(t, 'comments'), 'nodes'), 'comments')) {
        const author = opt(c, 'author', {})
        const bot = opt(author, '__typename') === 'Bot' ? '[bot]' : ''
        comments.push({
          id: `rc:${show(need(c, 'databaseId'))}`,
          author: textIn(opt(author, 'login', 'ghost'), 'a login') + bot,
          where: filled(line) ? `${show(need(t, 'path'))}:${show(line)}` : need(t, 'path'),
          body: need(c, 'body'),
          url: need(c, 'url'),
          resolved: need(t, 'isResolved'),
          thread: opt(t, 'id'),
        })
      }
    }
    return comments
  }

  async conversation(n: number): Promise<[Comment[], Review[]]> {
    const comments: Comment[] = []
    const reviews: Review[] = []
    for (const c of await this.pages(`repos/${this.project}/issues/${n}/comments`)) {
      comments.push({ id: `ic:${show(need(c, 'id'))}`, author: need(need(c, 'user'), 'login'), where: '', body: need(c, 'body'), url: need(c, 'html_url'), resolved: false })
    }
    for (const r of await this.pages(`${this.repo()}/pulls/${n}/reviews`)) {
      const state = need(r, 'state')
      if (state === 'APPROVED' || state === 'CHANGES_REQUESTED') {
        reviews.push({ id: `rv:${show(need(r, 'id'))}`, author: need(need(r, 'user'), 'login'), state: state.replace(/_/g, ' ').toLowerCase(), url: need(r, 'html_url') })
      }
      if (filled(opt(r, 'body'))) {
        comments.push({ id: `rv:${show(need(r, 'id'))}`, author: need(need(r, 'user'), 'login'), where: 'review summary', body: need(r, 'body'), url: need(r, 'html_url'), resolved: false })
      }
    }
    return [comments, reviews]
  }

  static readonly THREADS_QUERY = `
    query($owner: String!, $name: String!, $number: Int!, $after: String) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          reviewThreads(first: 100, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id isResolved path line originalLine
              comments(first: 100) { pageInfo { hasNextPage endCursor } nodes { databaseId author { login __typename } body url } }
            }
          }
        }
      }
    }`

  static readonly THREAD_COMMENTS_QUERY = `
    query($id: ID!, $after: String) {
      node(id: $id) {
        ... on PullRequestReviewThread {
          comments(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { databaseId author { login __typename } body url } }
        }
      }
    }`

  async graphql(query: string, fields: [string, unknown][]): Promise<unknown> {
    const cmd = [this.cli, 'api', 'graphql', '--hostname', this.host, '-f', `query=${query}`]
    for (const [k, v] of fields) cmd.push(typeof v === 'number' && Number.isInteger(v) ? '-F' : '-f', `${k}=${show(v)}`)
    return need(parseJson(await this.call(cmd)), 'data')
  }

  async reviewThreads(n: number): Promise<unknown[]> {
    const slash = this.project.indexOf('/')
    if (slash < 0) throw new ShapeError(`${this.project} isn't owner/name`)
    const owner = this.project.slice(0, slash)
    const name = this.project.slice(slash + 1)
    const threads: unknown[] = []
    let after: unknown = null
    for (;;) {
      const fields: [string, unknown][] = [['owner', owner], ['name', name], ['number', n], ...(filled(after) ? ([['after', after]] as [string, unknown][]) : [])]
      const page = need(need(need(await this.graphql(PrGitHub.THREADS_QUERY, fields), 'repository'), 'pullRequest'), 'reviewThreads')
      const nodes = items(need(page, 'nodes'), 'review threads')
      for (const t of nodes) {
        let more = need(t, 'comments')
        while (filled(opt(opt(more, 'pageInfo', {}), 'hasNextPage'))) {
          more = need(need(await this.graphql(PrGitHub.THREAD_COMMENTS_QUERY, [['id', need(t, 'id')], ['after', need(need(more, 'pageInfo'), 'endCursor')]]), 'node'), 'comments')
          items(need(need(t, 'comments'), 'nodes'), 'comments').push(...items(need(more, 'nodes'), 'comments'))
        }
      }
      threads.push(...nodes)
      if (!filled(need(need(page, 'pageInfo'), 'hasNextPage'))) return threads
      after = need(need(page, 'pageInfo'), 'endCursor')
    }
  }
}

const UNSETTLED: ReadonlySet<unknown> = new Set(['checking', 'unchecked', 'preparing', 'approvals_syncing', null])

export class PrGitLab extends GitLab {
  async snapshot(iid: number): Promise<Snap> {
    const mr = await this.api(`${this.proj()}/merge_requests/${iid}?include_diverged_commits_count=true`)
    const raw = need(mr, 'state')
    const state = raw === 'merged' ? 'merged' : raw === 'closed' ? 'closed' : 'open'
    const snap: Snap = {
      state,
      url: need(mr, 'web_url'),
      title: need(mr, 'title'),
      branch: need(mr, 'source_branch'),
      base: need(mr, 'target_branch'),
      sha: need(mr, 'sha'),
      fork: opt(mr, 'source_project_id') !== opt(mr, 'target_project_id'),
      checks: [],
      comments: [],
      reviews: [],
    }
    if (state !== 'open') return { ...snap, merged_sha: opt(mr, 'merge_commit_sha') || opt(mr, 'squash_commit_sha') || snap.sha }

    const dms = opt(mr, 'detailed_merge_status')
    const known = !UNSETTLED.has(dms)
    snap.conflict = known ? filled(opt(mr, 'has_conflicts')) || dms === 'conflict' : null
    snap.needs_rebase = known ? dms === 'need_rebase' : null
    snap.behind = opt(mr, 'diverged_commits_count') || 0

    const pipeline = opt(mr, 'head_pipeline')
    if (filled(pipeline) && (await this.testsHead(iid, opt(pipeline, 'ref'), opt(pipeline, 'sha'), need(mr, 'sha')))) snap.checks.push(...(await this.pipelineJobs(need(pipeline, 'id'))))

    for (const d of await this.pages(`${this.proj()}/merge_requests/${iid}/discussions`)) {
      for (const n of items(need(d, 'notes'), 'notes')) {
        if (filled(opt(n, 'system'))) continue
        const pos = opt(n, 'position', {})
        const path = opt(pos, 'new_path') || opt(pos, 'old_path')
        const line = opt(pos, 'new_line') || opt(pos, 'old_line')
        const where = filled(path) && filled(line) ? `${show(path)}:${show(line)}` : path || ''
        const id = show(need(n, 'id'))
        snap.comments.push({
          id: `note:${id}`,
          author: need(need(n, 'author'), 'username'),
          where,
          body: need(n, 'body'),
          url: `${show(need(mr, 'web_url'))}#note_${id}`,
          resolved: filled(opt(n, 'resolvable')) && filled(opt(n, 'resolved')),
          thread: opt(d, 'id'),
        })
      }
    }

    const approvals = await this.api(`${this.proj()}/merge_requests/${iid}/approvals`)
    for (const a of items(opt(approvals, 'approved_by', []), 'approved_by')) {
      const user = need(need(a, 'user'), 'username')
      snap.reviews.push({ id: `approval:${show(user)}`, author: user, state: 'approved', url: need(mr, 'web_url') })
    }
    return snap
  }

  async mergeRun(sha: string, base: string): Promise<MergeRun> {
    const [latest] = items((await this.api(`${this.proj()}/pipelines?sha=${quote(sha)}&ref=${quote(base)}&order_by=id&sort=desc&per_page=1`)) ?? [], 'pipelines')
    if (!latest) return { checks: [], runs_open: false, url: '' }
    return { checks: await this.pipelineJobs(need(latest, 'id')), runs_open: false, url: show(need(latest, 'web_url')) }
  }
}

const makeForge: Make = (kind, host, project) => (kind === ForgeKind.Github ? new PrGitHub(host, project, LOG) : new PrGitLab(host, project, LOG))

function prUrl(url: string): [PrGitHub | PrGitLab, number] | null {
  const p = parsePrUrl(url)
  return p ? [forgeFor(makeForge, p.repo) as PrGitHub | PrGitLab, p.number] : null
}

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

export function report(snap: Snap, state: PrState, me: string, stuckAfter: number, emit: Emit, note: Note = (t, m) => void trayNote(t, m, LOG)): void {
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

  reportChecks({ sha, checks: snap.checks, runs_open: snap.runs_open, isFresh: fresh }, state, stuckAfter, emit, (what, line) => {
    if (settings()['prBabysit.notifyStage']) note(`${show(snap.branch)}: ${what}`, line)
  })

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
export const TOLD = new Set<string>()

export type Outcomes = (key: string, session: string, tell?: Tell) => Outcome[]

export function approvalOutcomes(forge: Pick<Forge, 'host' | 'project'>, n: number, session: string, tell?: Tell, read: Outcomes = outcomes): Outcome[] {
  try {
    return read(prKey(forge, n), session, tell)
  } catch (err) {
    if (!(isSystemError(err) || err instanceof ShapeError || err instanceof SyntaxError)) throw err
    const said = `couldn't read the approvals folder: ${errorMessage(err)}`
    if (TOLD.has(said)) return []
    TOLD.add(said)
    const one = { text: said, ran: false }
    tell?.(one)
    return [one]
  }
}

type PrArgs = { url: string; cwd: string; interval: number; stuckAfter: number; session: string | null; once: boolean; set: string[] | null }

export type PrDeps = {
  write: Write
  sleep?: Sleep
  parseUrl?: (url: string) => [PrForge, number] | null
  findRemote?: (forge: PrForge, cwd: string) => Promise<string | null>
  preflight?: boolean
  takeLock?: (base: string, session: string) => Promise<Held | object | null>
  outcomes?: (forge: PrForge, n: number, session: string, tell: Tell) => Outcome[]
  note?: Note
  hosts?: () => readonly HostResult[]
  now?: () => number
  git?: Git
  ask?: Ask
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
  said: string | null = null
  mark: string | null = null
  readAt = 0
  how: string | null = null
  readonly errorAfter: number
  readonly log: typeof LOG
  readonly emit: Emit
  readonly deps: PrDeps

  constructor(args: PrArgs, forge: PrForge, n: number, base: string, remote: string, me: string, emit: Emit, deps: PrDeps) {
    this.args = args
    this.forge = forge
    this.n = n
    this.base = base
    this.remote = remote
    this.me = me
    this.emit = emit
    this.deps = deps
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
    this.emit(
      'watch',
      `${filled(this.state.sha) ? 'resumed' : 'attached'} ${show(snap.url)} "${flat(snap.title, 80)}", branch ${show(snap.branch)}${fork} -> ${show(snap.base)}, head ${show(snap.sha)}, remote ${this.remote}, ${open} open comment(s), polling every ${this.args.interval}s${saved}`,
    )
    this.attached = true
    const base = snap.base || ''
    const facts = [snap.branch, this.remote, base, upstream]
    const now = [notes.branch ?? null, notes.remote ?? null, notes.base ?? '', notes.base_remote ?? null]
    if (this.path && !facts.every((f, i) => f === now[i])) {
      this.notes = setNotes(notesPath(this.base, this.args.session ?? ''), [`branch=${show(snap.branch)}`, `remote=${this.remote}`, `base=${show(base)}`, `base_remote=${upstream}`])
    }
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

  tellHandoffs(url: string): void {
    if (this.path && tellHandoffs(url, this.state, this.args.session ?? '', this.emit, this.log)) savePrState(this.path, this.state)
  }

  tellSettings(): void {
    const now = babysitSettings(this.forge.cli === CLI.gh ? ForgeKind.Github : ForgeKind.Gitlab)
    if (this.args.once || now === this.said) return
    this.said = now
    this.emit('settings', now)
  }

  async pollOnce(): Promise<number | null> {
    if (this.state.after) return this.follow()
    const shared = this.args.once ? null : this.sharedRead()
    const mark = shared && 'mark' in shared ? shared.mark : null
    if (this.attached && mark !== null && mark === this.mark && this.now() - this.readAt < FULL_READ_S * 1000) {
      this.tellSettings()
      this.tellHandoffs(this.args.url)
      if (this.log.enabled(Level.Debug)) this.log.debug('poll skipped', { mark })
      return null
    }
    try {
      const started = performance.now()
      const snap = await this.forge.snapshot(this.n)
      if (this.log.enabled(Level.Debug)) this.log.debug('poll done', { ms: Math.round(performance.now() - started), sha: snap.sha, state: snap.state, mark })
      if (!this.attached) this.attach(snap)
      this.tellSettings()
      const was = this.state.sha ?? null
      report(snap, this.state, this.me, this.args.stuckAfter, this.emit, this.deps.note)
      if (this.path) savePrState(this.path, this.state)
      this.tellHandoffs(this.args.url)
      if (snap.state === 'open' && filled(was) && was !== snap.sha) supersedeOlder(prKey(this.forge, this.n), textIn(snap.sha, 'the head sha'), this.emit, this.log)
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
    return { state: this.state, emit: this.emit, log: this.log, now: () => this.now(), stuckAfter: this.args.stuckAfter }
  }

  save(): void {
    if (this.path) savePrState(this.path, this.state)
  }

  async follow(): Promise<number | null> {
    const a = afterOf(this.state)
    if (!this.attached && a) this.emit('watch', `resumed ${this.args.url}, merged, watching ${a.base} at ${a.sha} after the merge, polling every ${this.args.interval}s`)
    this.attached = true
    try {
      const isOver = await stepAfter(this.afterCx(), (sha, base) => this.forge.mergeRun(sha, base))
      this.failures = 0
      this.save()
      return isOver ? 0 : null
    } catch (err) {
      return this.failed(err)
    }
  }

  async goesOn(snap: Snap): Promise<boolean> {
    if (!this.path || snap.state !== 'merged') return false
    const session = this.args.session ?? ''
    const pr = { url: this.args.url, branch: show(snap.branch), base: show(snap.base), sha: show(snap.merged_sha) }
    const isOn = await startAfter(this.afterCx(), pr, this.forge.cli === CLI.gh ? ForgeKind.Github : ForgeKind.Gitlab, session, this.deps.ask ?? askToFollow)
    if (!isOn) return false
    setNotes(notesPath(this.base, session), [`follows=${pr.sha}`])
    this.save()
    return true
  }

  async end(snap: Snap): Promise<number | null> {
    let expired: string[] = []
    try {
      expired = expire(prKey(this.forge, this.n), show(snap.state))
    } catch (err) {
      if (!isSystemError(err)) throw err
      this.log.warn('proposals not expired', errFields(err))
    }
    this.emit(show(snap.state), show(snap.url) + (snap.state === 'merged' ? this.cleaned(show(snap.url)) : ''))
    if (await this.goesOn(snap)) return null
    this.log.info('watch ended', { state: snap.state, expired: expired.length })
    return 0
  }

  cleaned(url: string): string {
    if (!this.path) return ''
    const forge = this.forge.cli === CLI.gh ? 'gh' : 'gl'
    const pr = { forge, host: this.forge.host, repo: this.forge.project, number: this.n, url, head: '' } as const
    const note = this.deps.note ?? ((title: string, message: string) => void trayNote(title, message, LOG))
    return cleanedWorktree({ pr, notesFile: notesPath(this.base, this.args.session ?? ''), note, log: this.log, git: this.deps.git })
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
      const settled = this.deps.outcomes ? this.deps.outcomes(this.forge, this.n, this.args.session ?? '', tell) : approvalOutcomes(this.forge, this.n, this.args.session ?? '', tell)
      if (settled.some(one => one.ran || one.follows !== undefined)) {
        this.mark = null
        return
      }
      await sleep(Math.min(APPROVAL_CHECK, interval))
    }
  }
}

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
      { flags: ['--set'], dest: 'set', kind: OptKind.Append, metavar: 'KEY=VALUE', help: 'save a fact for this session (lease_sha, worktree, clone, branch, remote, base, base_remote, cleanup, follows; empty VALUE clears it), print what is saved, and exit; repeatable' },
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
    if (!args.once && stoppedByUser([COMMAND, ...argv], LOG)) {
      dropFollow(prKey(forge, n), 'unwatched')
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
