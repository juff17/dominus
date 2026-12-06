// dominus-watch-pr: watch a GitHub PR or GitLab MR and print one line per
// event worth acting on, for pr-babysit.
//
// Polls through `gh api` / `glab api`, as the CLI is logged in for the host.
// What has been told is kept in a cache file, so re-arming the watcher after
// a Monitor timeout never repeats an event.
//
// Events: [watch] [saved] [settings] [setup] [busy] [auth] [error] [push]
//         [failed] [manual] [stuck] [stage] [pipeline] [behind] [conflict]
//         [comment] [review] [approval] [merged] [closed] [unwatched]
//
// [settings] says what Settings let the agent do on its own, again whenever
// that changes. [approval] is a proposal of this session's settled in the
// tray, Alt+A or by the agent itself. Facts the babysitting agent must not
// lose (lease_sha, worktree, clone) are kept with --set in a notes file
// beside the state, and printed again on the [watch] line.
//
// Pipeline events end with "| <progress>": every stage in pipeline order with
// its state, e.g. "CI ✓ · QA ⏳ · EU".

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'

import { writeAtomic } from '../../core/json.ts'
import { logger } from '../../core/log.ts'
import { cli, sessionOr } from './cli.ts'
import { type Outcome, type Tell, expire, loadNotes, notesPath, outcomes, prBase, prKey, setNotes, showNotes, type Notes } from './babysit.ts'
import { type Spec, fail, parse } from './args.ts'
import { ApiError, AuthError, type Forge, GitHub, GitLab, type Job, type Make, TimeoutExpired, UNFINISHED, ageMinutes, duration, parsePrUrl, parseRemote, progress, run, stages } from './forge.ts'
import { PyError, asStr, errFields, get, head, isDict, isOsError, item, iter, len, or, pyEq, pyJson, pyLoads, pyMessage, pyStr, quote, truthy, typeError, typeName, valueError } from './py.ts'
import {
  type Emit,
  Exit,
  FIRST_CALL_WAITS,
  type Held,
  type Sleep,
  type State,
  type Write,
  emitter,
  firstCall,
  flat,
  isRetryable,
  isShape,
  loadState,
  once,
  pollFailed,
  saveState,
  sessionState,
  settings,
  sleepS,
  stoppedByUser,
  takeLock as takePidLock,
  trayNote,
} from './shared.ts'

export const LOG = logger('watch_pr')
// The name a skill runs it by, which a stop request's command holds.
export const COMMAND = 'dominus-watch-pr'
// How this module shows in a process's argv, which a take-over checks.
const ENTRY = 'services/watchers/pr.ts'

// ------------------------------------------------------------ snapshots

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
}

// What the watch needs of a forge: a stand-in in tests.
export type PrForge = Pick<Forge, 'host' | 'project' | 'cli' | 'loginHint' | 'problem'> & {
  me(): Promise<string>
  snapshot(n: number): Promise<Snap>
}

const notGreater = (a: unknown, b: number): boolean => {
  if (typeof a !== 'number') throw typeError(`'>' not supported between instances of '${typeName(a)}' and 'int'`)
  return !(a > b)
}

export class PrGitHub extends GitHub {
  runsOpen = false

  async snapshot(n: number): Promise<Snap> {
    const pr = await this.api(`${this.repo()}/pulls/${n}`)
    const sha = item(item(pr, 'head'), 'sha')
    const snap: Snap = {
      state: truthy(get(pr, 'merged')) ? 'merged' : item(pr, 'state') === 'closed' ? 'closed' : 'open',
      url: item(pr, 'html_url'),
      title: item(pr, 'title'),
      branch: item(item(pr, 'head'), 'ref'),
      base: item(item(pr, 'base'), 'ref'),
      sha,
      fork: !pyEq(get(or(get(item(pr, 'head'), 'repo'), {}), 'full_name'), item(item(item(pr, 'base'), 'repo'), 'full_name')),
      checks: [],
      comments: [],
      reviews: [],
    }
    if (snap.state !== 'open') return snap

    const ms = get(pr, 'mergeable_state')
    const known = get(pr, 'mergeable') !== null && ms !== 'unknown'
    snap.conflict = known ? ms === 'dirty' : null
    snap.needs_rebase = known ? ms === 'behind' : null
    const cmp = await this.api(`${this.repo()}/compare/${quote(snap.base)}...${pyStr(sha)}`)
    snap.behind = get(cmp, 'behind_by', 0)

    snap.checks = await this.checks(sha)
    snap.runs_open = this.runsOpen
    const threads = await this.threadComments(n)
    const [conversation, reviews] = await this.conversation(n)
    snap.reviews = reviews
    snap.comments = [...threads, ...conversation]
    return snap
  }

  // Check runs, outside CI statuses, and workflow runs waiting for a
  // maintainer, as jobs.
  async checks(sha: unknown): Promise<Job[]> {
    const checks = (await this.pages(`${this.repo()}/commits/${pyStr(sha)}/check-runs`, 'check_runs')).map(c => this.check(c))
    // The combined status gives its first 30. A commit with more is read
    // whole, or a red one past them would pass for green.
    const path = `${this.repo()}/commits/${pyStr(sha)}/status`
    const combined = await this.api(path)
    let statuses = get(combined, 'statuses', [])
    if (!notGreater(or(get(combined, 'total_count'), 0), len(statuses))) statuses = await this.pages(path, 'statuses')
    for (const s of iter(statuses)) {
      const raw = item(s, 'state')
      const state = raw === 'success' ? 'success' : raw === 'pending' ? 'pending' : 'failed'
      const context = item(s, 'context')
      checks.push({
        id: `status:${pyStr(context)}`,
        // Each status posted has its own id: a run again on this head is told again.
        run: pyStr(or(get(s, 'id'), '')),
        name: context,
        group: context,
        job: context,
        status: state,
        url: or(get(s, 'target_url'), ''),
        waited: state === 'pending' ? ageMinutes(get(s, 'created_at')) : 0,
        started: get(s, 'created_at'),
        finished: state !== 'pending' ? get(s, 'updated_at') : null,
        allow_failure: false,
      })
    }
    // A run waiting for first-time-contributor approval has no check runs
    // yet. A workflow run still going whose jobs have no check runs yet keeps
    // the head from reading as finished on the checks seen so far.
    const runs = await this.api(`${this.repo()}/actions/runs?head_sha=${pyStr(sha)}&per_page=100`)
    this.runsOpen = iter(get(runs, 'workflow_runs', [])).some(r => !['completed', 'action_required'].includes(get(r, 'status') as string))
    for (const r of iter(get(runs, 'workflow_runs', []))) {
      // GitHub says so in the conclusion, with the status completed.
      if (get(r, 'conclusion') === 'action_required' || item(r, 'status') === 'action_required') {
        checks.push({ id: `run:${pyStr(item(r, 'id'))}`, name: `workflow ${pyStr(item(r, 'name'))} (action required)`, status: 'manual', url: item(r, 'html_url'), waited: 0, allow_failure: false })
      }
    }
    return checks
  }

  // Every comment in the review threads on the diff, resolved or not.
  async threadComments(n: number): Promise<Comment[]> {
    const comments: Comment[] = []
    for (const t of await this.reviewThreads(n)) {
      const line = or(get(t, 'line'), get(t, 'originalLine'))
      for (const c of iter(item(item(t, 'comments'), 'nodes'))) {
        const author = or(get(c, 'author'), {})
        // GraphQL drops the "[bot]" suffix that REST logins carry.
        const bot = get(author, '__typename') === 'Bot' ? '[bot]' : ''
        const id = item(c, 'databaseId')
        const login = get(author, 'login', 'ghost')
        if (typeof login !== 'string') throw typeError(`unsupported operand type(s) for +: '${typeName(login)}' and 'str'`)
        comments.push({
          id: `rc:${pyStr(id)}`,
          author: login + bot,
          where: truthy(line) ? `${pyStr(item(t, 'path'))}:${pyStr(line)}` : item(t, 'path'),
          body: item(c, 'body'),
          url: item(c, 'url'),
          resolved: item(t, 'isResolved'),
          thread: get(t, 'id'),
        })
      }
    }
    return comments
  }

  // [comments, reviews]: the conversation's comments and review summaries,
  // then the approvals and change requests. Neither can be resolved, so
  // they always count as open.
  async conversation(n: number): Promise<[Comment[], Review[]]> {
    const comments: Comment[] = []
    const reviews: Review[] = []
    for (const c of await this.pages(`repos/${this.project}/issues/${n}/comments`)) {
      comments.push({ id: `ic:${pyStr(item(c, 'id'))}`, author: item(item(c, 'user'), 'login'), where: '', body: item(c, 'body'), url: item(c, 'html_url'), resolved: false })
    }
    for (const r of await this.pages(`${this.repo()}/pulls/${n}/reviews`)) {
      const state = item(r, 'state')
      if (state === 'APPROVED' || state === 'CHANGES_REQUESTED') {
        reviews.push({ id: `rv:${pyStr(item(r, 'id'))}`, author: item(item(r, 'user'), 'login'), state: asStr(item(r, 'state'), 'replace').replace(/_/g, ' ').toLowerCase(), url: item(r, 'html_url') })
      }
      if (truthy(get(r, 'body'))) {
        comments.push({ id: `rv:${pyStr(item(r, 'id'))}`, author: item(item(r, 'user'), 'login'), where: 'review summary', body: item(r, 'body'), url: item(r, 'html_url'), resolved: false })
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
    // -F types numbers. -f keeps a cursor a string.
    for (const [k, v] of fields) cmd.push(typeof v === 'number' && Number.isInteger(v) ? '-F' : '-f', `${k}=${pyStr(v)}`)
    return item(pyLoads(await run(cmd, this.log)), 'data')
  }

  // Resolved state exists only in GraphQL, not on the REST comments API.
  async reviewThreads(n: number): Promise<unknown[]> {
    const slash = this.project.indexOf('/')
    if (slash < 0) throw valueError('not enough values to unpack (expected 2, got 1)')
    const owner = this.project.slice(0, slash)
    const name = this.project.slice(slash + 1)
    const threads: unknown[] = []
    let after: unknown = null
    for (;;) {
      const fields: [string, unknown][] = [['owner', owner], ['name', name], ['number', n], ...(truthy(after) ? ([['after', after]] as [string, unknown][]) : [])]
      const page = item(item(item(await this.graphql(PrGitHub.THREADS_QUERY, fields), 'repository'), 'pullRequest'), 'reviewThreads')
      for (const t of iter(item(page, 'nodes'))) {
        let more = item(t, 'comments')
        while (truthy(get(or(get(more, 'pageInfo'), {}), 'hasNextPage'))) {
          more = item(item(await this.graphql(PrGitHub.THREAD_COMMENTS_QUERY, [['id', item(t, 'id')], ['after', item(item(more, 'pageInfo'), 'endCursor')]]), 'node'), 'comments')
          const nodes = item(item(t, 'comments'), 'nodes')
          if (!Array.isArray(nodes)) throw typeError(`'${typeName(nodes)}' object is not iterable`)
          nodes.push(...iter(item(more, 'nodes')))
        }
      }
      threads.push(...iter(item(page, 'nodes')))
      if (!truthy(item(item(page, 'pageInfo'), 'hasNextPage'))) return threads
      after = item(item(page, 'pageInfo'), 'endCursor')
    }
  }
}

const UNSETTLED: ReadonlySet<unknown> = new Set(['checking', 'unchecked', 'preparing', 'approvals_syncing', null])

export class PrGitLab extends GitLab {
  async snapshot(iid: number): Promise<Snap> {
    const mr = await this.api(`${this.proj()}/merge_requests/${iid}?include_diverged_commits_count=true`)
    const raw = item(mr, 'state')
    const state = raw === 'merged' ? 'merged' : raw === 'closed' ? 'closed' : 'open'
    const snap: Snap = {
      state,
      url: item(mr, 'web_url'),
      title: item(mr, 'title'),
      branch: item(mr, 'source_branch'),
      base: item(mr, 'target_branch'),
      sha: item(mr, 'sha'),
      fork: !pyEq(get(mr, 'source_project_id'), get(mr, 'target_project_id')),
      checks: [],
      comments: [],
      reviews: [],
    }
    if (state !== 'open') return snap

    const dms = get(mr, 'detailed_merge_status')
    const known = !UNSETTLED.has(dms)
    snap.conflict = known ? truthy(get(mr, 'has_conflicts')) || dms === 'conflict' : null
    snap.needs_rebase = known ? dms === 'need_rebase' : null
    snap.behind = or(get(mr, 'diverged_commits_count'), 0)

    const pipeline = get(mr, 'head_pipeline')
    if (truthy(pipeline) && (await this.testsHead(iid, get(pipeline, 'ref'), get(pipeline, 'sha'), item(mr, 'sha')))) snap.checks.push(...(await this.pipelineJobs(item(pipeline, 'id'))))

    for (const d of await this.pages(`${this.proj()}/merge_requests/${iid}/discussions`)) {
      for (const n of iter(item(d, 'notes'))) {
        if (truthy(get(n, 'system'))) continue
        const pos = or(get(n, 'position'), {})
        const path = or(get(pos, 'new_path'), get(pos, 'old_path'))
        const line = or(get(pos, 'new_line'), get(pos, 'old_line'))
        const where = truthy(path) && truthy(line) ? `${pyStr(path)}:${pyStr(line)}` : or(path, '')
        const id = item(n, 'id')
        snap.comments.push({
          id: `note:${pyStr(id)}`,
          author: item(item(n, 'author'), 'username'),
          where,
          body: item(n, 'body'),
          url: `${pyStr(item(mr, 'web_url'))}#note_${pyStr(item(n, 'id'))}`,
          resolved: truthy(get(n, 'resolvable')) && truthy(get(n, 'resolved')),
          thread: get(d, 'id'),
        })
      }
    }

    const approvals = await this.api(`${this.proj()}/merge_requests/${iid}/approvals`)
    for (const a of iter(get(approvals, 'approved_by', []))) {
      const user = item(item(a, 'user'), 'username')
      snap.reviews.push({ id: `approval:${pyStr(user)}`, author: user, state: 'approved', url: item(mr, 'web_url') })
    }
    return snap
  }
}

export const makeForge: Make = (kind, host, project) => (kind === 'github' ? new PrGitHub(host, project, LOG) : new PrGitLab(host, project, LOG))

// [forge, number] of a PR or MR link, or null.
export function prUrl(url: string): [PrGitHub | PrGitLab, number] | null {
  const p = parsePrUrl(url, makeForge)
  return p ? [p[0] as PrGitHub | PrGitLab, p[1]] : null
}

// ------------------------------------------------------------ settings

const REBASE: Record<string, string> = {
  off: 'auto rebase off: rebase only for a conflict or when the host requires it',
  clean: 'auto rebase when clean: rebase whenever behind, but abort and ask on a conflict',
  always: 'auto rebase always: rebase whenever behind, resolving conflicts',
}
const REPLY: Record<string, string> = {
  off: 'replies off: never propose replies, keep them for the briefing',
  draft: 'replies drafted: propose each reply for approval',
  agent: "replies yours to approve: propose each reply, then approve it yourself once it's right",
  post: 'replies posted: propose each reply, it posts without asking',
}

// What Settings say the babysitting agent may do on its own, as [settings]
// tells it.
export function babysitSettings(): string {
  const s = settings()
  return [
    s['prBabysit.autoFix'] ? 'auto-fix on' : 'auto-fix off: ask before fixing any comment',
    REBASE[s['prBabysit.autoRebase']] ?? REBASE.off,
    REPLY[s['approvals.reply']] ?? REPLY.draft,
  ].join(', ')
}

// ------------------------------------------------------------ state

export type PrState = State & { comments: Set<unknown>; resolved?: Set<unknown> }
const SETS = ['comments', 'events'] as const
// Not saved: set on a state from before "resolved" until its first report.
export const UPGRADED = '_upgraded'

// The state, or null. "resolved" came later: a state saved before it has
// none, which mustn't make the whole state unreadable. Such a watcher never
// kept a resolved thread's comments, so the replies made while it was
// resolved are taken as read on its first poll.
export function loadPrState(path: string): PrState | null {
  const state = loadState(path, SETS) as PrState | null
  if (state !== null) {
    if (!('resolved' in state)) state[UPGRADED] = true
    state.resolved = new Set(truthy(state.resolved) ? iter(state.resolved) : [])
  }
  return state
}

export function savePrState(path: string, state: PrState): void {
  const rest = Object.fromEntries(Object.entries(state).filter(([k]) => k !== 'resolved' && k !== UPGRADED))
  saveState(path, { ...rest, resolved: state.resolved ?? new Set() }, [...SETS, 'resolved'])
}

// What tells one run of a check from another of the same id (a commit status
// posted again), or ''.
const runOf = (c: Job): string => (truthy(c.run) ? `#${pyStr(c.run)}` : '')

export type Note = (title: string, message: string) => void

// The events one snapshot holds that `state` hasn't told yet.
export function report(snap: Snap, state: PrState, me: string, stuckAfter: number, emit: Emit, note: Note = (t, m) => void trayNote(t, m, LOG)): void {
  const sha = snap.sha
  const sh = head(sha, 8)
  // Stages already finished when a head is first seen are not news.
  const fresh = !pyEq(state.sha ?? null, sha)
  const groups = stages(snap.checks)
  const line = progress(groups)
  const tail = line ? ` | ${line}` : ''

  if (truthy(state.sha) && !pyEq(state.sha, sha)) emit('push', `head moved to ${sh}`)
  state.sha = sha

  const behind = snap.behind ?? null
  const rebase = snap.needs_rebase ?? null
  const conflict = snap.conflict ?? null
  if (conflict !== null && !pyEq(conflict, state.conflict ?? null)) {
    if (truthy(conflict)) emit('conflict', `${pyStr(snap.branch)} has merge conflicts with ${pyStr(snap.base)}`)
    state.conflict = conflict
  }
  const lagging = truthy(behind) || truthy(rebase)
  if (rebase !== null) {
    const prev = truthy(state.lagging) ? iter(state.lagging) : [false, false]
    if (!(prev.length === 2 && pyEq(prev[0], lagging) && pyEq(prev[1], rebase))) {
      if (lagging) emit('behind', `${pyStr(snap.branch)} is ${pyStr(behind)} commit(s) behind ${pyStr(snap.base)}${truthy(rebase) ? ', and the host requires a rebase before merge' : ''}`)
      state.lagging = [lagging, rebase]
    }
  }

  const blocking = snap.checks.filter(c => !truthy(c.allow_failure))
  for (const c of snap.checks) {
    let tag: string | null = null
    if (c.status === 'failed') tag = 'failed'
    else if (c.status === 'manual' && !truthy(c.allow_failure)) tag = 'manual'
    if (tag && once(state, `${pyStr(sha)}:${pyStr(c.id)}${runOf(c)}:${c.status}`)) {
      const optional = truthy(c.allow_failure) ? ' (allowed to fail)' : ''
      emit(tag, `${pyStr(c.name)}${optional} id=${pyStr(c.id)} ${pyStr(c.url)}${tail}`)
    }
    if (c.status === 'pending' && c.waited >= stuckAfter && once(state, `${pyStr(sha)}:${pyStr(c.id)}:stuck`)) {
      emit('stuck', `${pyStr(c.name)} has waited ${Math.trunc(c.waited)} min for a runner id=${pyStr(c.id)} ${pyStr(c.url)}${tail}`)
    }
  }

  const finished = blocking.length > 0 && !blocking.some(c => UNFINISHED.has(c.status)) && !truthy(snap.runs_open)
  for (const g of groups) {
    // The pipeline event carries the last stages, so they are not sent twice.
    if (g.done && once(state, `${pyStr(sha)}:stage:${pyStr(g.name)}`) && !(fresh || finished)) {
      emit('stage', `${pyStr(g.name)} ${g.status} for ${sh} | ${progress(groups, g.name)}`)
      if (settings()['prBabysit.notifyStage']) note(`${pyStr(snap.branch)}: ${pyStr(g.name)} ${g.status}`, progress(groups, g.name))
    }
  }
  if (finished) {
    const failed = blocking.filter(c => c.status === 'failed').map(c => c.name)
    const canceled = blocking.filter(c => c.status === 'canceled').map(c => c.name)
    const [result, names] = failed.length ? ['failed', failed] : canceled.length ? ['canceled', canceled] : ['passed', []]
    // Told again when more checks finish than were seen at first, and when a
    // retried job (a new id) or a status posted again ends, even as before.
    const runs = createHash('sha1')
      .update(
        blocking
          .map(c => `${pyStr(c.id)}${runOf(c)}=${c.status}`)
          .sort()
          .join('\n'),
        'utf8',
      )
      .digest('hex')
      .slice(0, 12)
    if (once(state, `${pyStr(sha)}:pipeline:${result}:${blocking.length}:${runs}`)) {
      const detail = names.length ? `: ${names.map(pyStr).join(', ')}` : ''
      emit('pipeline', `${result} for ${sh}${duration(blocking)}, ${names.length} of ${blocking.length} checks ${names.length ? result : 'failed'}${detail}${tail}`)
    }
  }

  for (const r of snap.reviews) {
    if (r.author !== me && once(state, `review:${pyStr(r.id)}`)) emit('review', `@${pyStr(r.author)} ${pyStr(r.state)} ${pyStr(r.url)}`)
  }

  // A resolved thread's comments, when first seen, are kept aside: told if
  // it's reopened, not now. One added to a thread seen before is news even
  // while it's resolved, as a reply to a resolved thread doesn't reopen it.
  if (!state.resolved) state.resolved = new Set()
  const quiet = state.resolved
  if (truthy(state[UPGRADED])) {
    for (const c of snap.comments) if (truthy(c.resolved) && !state.comments.has(c.id)) quiet.add(c.id)
  }
  delete state[UPGRADED]
  const known = new Set(snap.comments.filter(c => truthy(c.thread) && (state.comments.has(c.id) || quiet.has(c.id))).map(c => c.thread))
  for (const c of snap.comments) {
    if (state.comments.has(c.id)) continue
    if (truthy(c.resolved) && (quiet.has(c.id) || !known.has(c.thread ?? null))) {
      quiet.add(c.id)
      continue
    }
    state.comments.add(c.id)
    if (c.author === me) continue
    const where = truthy(c.where) ? ` on ${pyStr(c.where)}` : ''
    emit('comment', `@${pyStr(c.author)}${where}: "${flat(c.body, 240)}" id=${pyStr(c.id)} ${pyStr(c.url)}`)
  }
}

// ------------------------------------------------------------ the clone

// The clone's remote for the PR's repo, or null.
export async function findRemote(forge: Pick<Forge, 'host' | 'project'>, cwd: string, git: (cwd: string) => Promise<string> = c => run(['git', 'remote', '-v'], LOG, c)): Promise<string | null> {
  let out: string
  try {
    out = await git(cwd)
  } catch (err) {
    if (err instanceof ApiError || err instanceof AuthError || isOsError(err)) return null
    throw err
  }
  // A remote's port is its ssh or https port, not the web one, so only the
  // host name is compared.
  const wantHost = forge.host.split(':')[0].toLowerCase()
  const wantProject = forge.project.toLowerCase()
  const byPath = new Set<string>()
  for (const line of out.split('\n')) {
    if (line === '') continue
    const words = line.split(/\s+/).filter(Boolean)
    if (words.length < 2) throw valueError(`not enough values to unpack (expected 2, got ${words.length})`)
    const [name, url] = words
    const [host, project] = parseRemote(url)
    if (host.toLowerCase() === wantHost && project.toLowerCase() === wantProject) return name
    const alias = !host.includes('.') || host.toLowerCase().startsWith(`${wantHost}-`) || host.toLowerCase().startsWith(`${wantHost}_`)
    if (project.toLowerCase() === wantProject && alias) byPath.add(name)
  }
  // An ssh host alias (git@github-work:org/repo, for a second identity)
  // names no web host: the one remote with the project's path is it.
  return byPath.size === 1 ? [...byPath][0] : null
}

// ------------------------------------------------------------ the lock

// How long a re-arm waits for the same session's older watcher to let go.
export const TAKEOVER_S = 10

// Not a .json: sessionState() clears the PR's other *.json files.
export const holderPath = (base: string): string => `${base}.lock-holder`

// Whether `pid` is a watcher of this PR for `session`, so a pid the holder
// file names that now belongs to something else is never signalled. The pid
// means something only while both watchers share a pid namespace, which they
// do: the hub never sandboxes a monitor's session.
export function isWatcher(pid: number, session: string, readArgv: (pid: number) => string[] = p => readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0')): boolean {
  let argv: string[]
  try {
    argv = readArgv(pid)
  } catch {
    return false
  }
  const named = argv.some(a => a.endsWith(ENTRY) || basename(a) === 'watch_pr.py')
  return named && (argv.includes(`--session=${session}`) || argv.some((a, i) => a === '--session' && argv[i + 1] === session))
}

// The PR's lock, which one session's watcher holds at a time, or null while
// another session's holds it. A re-arm can start while the watcher it
// replaces is still being stopped: the same session's older watcher is
// stopped and waited for, so the re-arm takes over rather than end at [busy].
export async function takeLock(base: string, session: string, sleep: Sleep = sleepS, waitS = TAKEOVER_S): Promise<Held | null> {
  const path = `${base}.lock`
  let lock = takePidLock(path)
  if (!lock) {
    let held: unknown
    try {
      held = JSON.parse(readFileSync(holderPath(base), 'utf8'))
    } catch {
      held = {}
    }
    if (!isDict(held) || held.session !== session) return null
    lock = await takeOver(path, held.pid, session, sleep, waitS)
  }
  if (lock) {
    // Who holds it, for a re-arm of the same session to find.
    try {
      writeAtomic(holderPath(base), pyJson({ session, pid: process.pid }))
    } catch (err) {
      LOG.warn('lock holder not written', { path: holderPath(base), ...errFields(err) })
    }
  }
  return lock
}

async function takeOver(path: string, pid: unknown, session: string, sleep: Sleep, waitS: number): Promise<Held | null> {
  if (typeof pid === 'number' && Number.isInteger(pid) && pid !== process.pid && isWatcher(pid, session)) {
    try {
      process.kill(pid, 'SIGTERM')
      LOG.info('old watcher stopped', { pid, session })
    } catch (err) {
      LOG.warn('old watcher not stopped', { pid, session, ...errFields(err) })
    }
  }
  const deadline = performance.now() + waitS * 1000
  while (performance.now() < deadline) {
    const lock = takePidLock(path)
    if (lock) return lock
    await sleep(0.2)
  }
  LOG.warn('old watcher kept the lock', { pid, session })
  return null
}

// ------------------------------------------------------------ the watch

export const APPROVAL_CHECK = 2
// What approvalOutcomes() has told about the folder, for the watcher's life.
export const TOLD = new Set<string>()

export type Outcomes = (key: string, session: string, tell?: Tell) => Outcome[]

// The settled approvals not yet told, each given to `tell` before its
// proposal leaves. A broken approvals folder mustn't end the watch. The
// next check tries again, and the same error is told once.
export function approvalOutcomes(forge: Pick<Forge, 'host' | 'project'>, n: number, session: string, tell?: Tell, read: Outcomes = outcomes): Outcome[] {
  try {
    return read(prKey(forge, n), session, tell)
  } catch (err) {
    if (!(isOsError(err) || (err instanceof PyError && ['ValueError', 'JSONDecodeError', 'KeyError'].includes(err.type)))) throw err
    const said = `couldn't read the approvals folder: ${pyMessage(err)}`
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
  // Stand-ins for tests.
  parseUrl?: (url: string) => [PrForge, number] | null
  findRemote?: (forge: PrForge, cwd: string) => Promise<string | null>
  preflight?: boolean
  takeLock?: (base: string, session: string) => Promise<Held | object | null>
  outcomes?: (forge: PrForge, n: number, session: string, tell: Tell) => Outcome[]
  note?: Note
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
    // Settings may hold a fraction. 2.5 failed polls means the third.
    this.errorAfter = Math.ceil(settings()['prBabysit.errorAfter'])
    this.log = LOG.child({ pr: prKey(forge, n), session: args.session ?? undefined })
    this.log.info('watch started', { interval: args.interval, stuckAfter: args.stuckAfter, once: args.once })
  }

  // The [watch] line, once, and the branch and remote a push proposal needs.
  attach(snap: Snap): void {
    const notes = this.notes
    // The PR repo's own remote, before a fork's: the base branch is on it.
    const upstream = this.remote
    // A remote saved with --set (a fork's) wins over the PR repo's.
    this.remote = notes.remote || this.remote
    const fork = truthy(snap.fork) ? ' (from a fork)' : ''
    const open = snap.comments.filter(c => !truthy(c.resolved) && c.author !== this.me).length
    const saved = Object.keys(notes).length ? ` | saved: ${showNotes(notes)}` : ''
    this.emit(
      'watch',
      `${truthy(this.state.sha) ? 'resumed' : 'attached'} ${pyStr(snap.url)} "${flat(snap.title, 80)}", branch ${pyStr(snap.branch)}${fork} -> ${pyStr(snap.base)}, head ${pyStr(snap.sha)}, remote ${this.remote}, ${open} open comment(s), polling every ${this.args.interval}s${saved}`,
    )
    this.attached = true
    // Where the PR merges into, so a push lists only its own commits.
    const base = or(snap.base ?? null, '')
    const facts = [snap.branch, this.remote, base, upstream]
    const now = [notes.branch ?? null, notes.remote ?? null, notes.base ?? '', notes.base_remote ?? null]
    if (this.path && !facts.every((f, i) => pyEq(f, now[i]))) {
      this.notes = setNotes(notesPath(this.base, this.args.session ?? ''), [`branch=${pyStr(snap.branch)}`, `remote=${this.remote}`, `base=${pyStr(base)}`, `base_remote=${upstream}`])
    }
  }

  // One poll and its events: the exit code once the watch is over (merged,
  // closed, or the login refused), else null.
  async pollOnce(): Promise<number | null> {
    try {
      const started = performance.now()
      const snap = await this.forge.snapshot(this.n)
      if (this.log.enabled('debug')) this.log.debug('poll done', { ms: Math.round(performance.now() - started), sha: snap.sha, state: snap.state })
      if (!this.attached) this.attach(snap)
      if (!this.args.once && babysitSettings() !== this.said) {
        this.said = babysitSettings()
        this.emit('settings', this.said)
      }
      report(snap, this.state, this.me, this.args.stuckAfter, this.emit, this.deps.note)
      if (this.path) savePrState(this.path, this.state)
      // Only a whole poll counts: one whose events or saved state keep
      // failing (a full disk) reaches [error] like a failed call.
      this.failures = 0
      if (snap.state !== 'open') return this.end(snap)
    } catch (err) {
      if (err instanceof AuthError) {
        this.emit('auth', `${this.forge.loginHint()} (${err.message})`)
        this.log.error('token refused', errFields(err))
        return 2
      }
      // A body of an unexpected shape or a state file that can't be written
      // is retried like a failed call, not a crash.
      if (!isRetryable(err)) throw err
      this.failures++
      pollFailed(this.emit, this.log, this.failures, this.errorAfter, err)
    }
    return null
  }

  // Nothing waiting on the user can still apply to a merged or closed PR, so
  // it leaves the tray and Monitors with the watch.
  end(snap: Snap): number {
    let expired: string[] = []
    try {
      expired = expire(prKey(this.forge, this.n), pyStr(snap.state))
    } catch (err) {
      if (!isOsError(err)) throw err
      this.log.warn('proposals not expired', errFields(err))
    }
    this.emit(pyStr(snap.state), snap.url)
    this.log.info('watch ended', { state: snap.state, expired: expired.length })
    return 0
  }

  // Sits out the poll interval, telling settled approvals within a couple of
  // seconds. One that ran (a push, a retry) changed the PR, so the wait ends
  // there and the PR is polled at once.
  async waitForApprovals(): Promise<void> {
    const interval = this.args.interval
    const sleep = this.deps.sleep ?? sleepS
    const tell: Tell = one => this.emit('approval', one.text)
    for (let i = 0; i < Math.max(1, Math.floor(interval / APPROVAL_CHECK)); i++) {
      const settled = this.deps.outcomes ? this.deps.outcomes(this.forge, this.n, this.args.session ?? '', tell) : approvalOutcomes(this.forge, this.n, this.args.session ?? '', tell)
      if (settled.some(one => one.ran)) return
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
    description: 'Watch a GitHub PR or GitLab MR and print one line per event worth acting on.',
    positionals: [{ dest: 'url', help: 'PR or MR URL' }],
    options: [
      { flags: ['-C'], dest: 'cwd', dflt: '.', help: 'local clone of the PR\'s repo (default: .)' },
      { flags: ['--interval'], dest: 'interval', int: true, dflt: interval, help: `seconds between polls (default ${interval}, from Settings)` },
      { flags: ['--stuck-after'], dest: 'stuck_after', int: true, dflt: stuck, help: `minutes a job may wait for a runner before [stuck] (default ${stuck}, from Settings)` },
      { flags: ['--session'], dest: 'session', help: 'babysit session id; reuse it on every re-arm (default: $CLAUDE_CODE_SESSION_ID; required unless --once)' },
      { flags: ['--once'], dest: 'once', kind: 'flag', help: 'poll once and print events; no lock, state not saved' },
      { flags: ['--set'], dest: 'set', kind: 'append', metavar: 'KEY=VALUE', help: 'save a fact for this session (lease_sha, worktree, clone, branch, remote, base, base_remote; empty VALUE clears it), print what is saved, and exit; repeatable' },
    ],
  }
}

// The user's login on the forge, whose own comments and reviews are not
// news. Ends with [auth] or [setup] when the forge can't be reached, after a
// minute or so of trying (once: at the first failure).
async function whoami(forge: PrForge, emit: Emit, onceOnly: boolean, sleep: Sleep): Promise<string> {
  try {
    return await firstCall(() => forge.me(), LOG, onceOnly ? [] : FIRST_CALL_WAITS, sleep)
  } catch (err) {
    if (err instanceof AuthError) {
      emit('auth', `${forge.loginHint()} (${err.message})`)
      throw new Exit(2)
    }
    if (err instanceof ApiError || err instanceof TimeoutExpired || (isShape(err) && !(err instanceof PyError && ['IndexError', 'AttributeError'].includes(err.type)))) {
      emit('setup', `cannot reach ${forge.host} through ${forge.cli}: ${pyMessage(err)}`)
      throw new Exit(2)
    }
    throw err
  }
}

// The watch from its command line. Resolves to its exit code.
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
      emit('setup', `not a PR or MR URL: ${args.url}`)
      return 2
    }
    const [forge, n] = parsedUrl
    if (args.set) {
      if (!args.session) throw fail(sp, '--set needs --session')
      let notes: Notes
      try {
        notes = setNotes(notesPath(prBase(forge, n), args.session), args.set)
      } catch (err) {
        if (err instanceof PyError && err.type === 'ValueError') throw fail(sp, err.message)
        throw err
      }
      emit('saved', showNotes(notes) || 'nothing')
      return 0
    }
    if (!args.once && stoppedByUser([COMMAND, ...argv], LOG)) {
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
    // Held until the watch ends: it is what keeps a second watcher off.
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

if (import.meta.main) await cli(LOG, (argv, write) => main(argv, { write }), process.argv.slice(2))
