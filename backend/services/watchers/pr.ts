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
// tray, the desktop app or by the agent itself. Facts the babysitting agent must not
// lose (lease_sha, worktree, clone) are kept with --set in a notes file
// beside the state, and printed again on the [watch] line.
//
// Pipeline events end with "| <progress>": every stage in pipeline order with
// its state, e.g. "CI ✓ · QA ⏳ · EU".

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'

import { ApiError, AuthError, CLI, loginHint, parsePrUrl, parseRemote, quote } from '../../core/forge.ts'
import { writeAtomic } from '../../core/json.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { type Spec, fail, parse } from './args.ts'
import { type Notes, NotesError, type Outcome, type Tell, expire, loadNotes, notesPath, outcomes, prBase, prKey, setNotes, showNotes } from './babysit.ts'
import { cli, sessionOr } from './cli.ts'
import { type Forge, GitHub, GitLab, type Job, type Make, UNFINISHED, ageMinutes, callFor, duration, forgeFor, progress, stages } from './forge.ts'
import { ShapeError, filled, isDict, items, need, opt, parseJson, show, textIn } from './reply.ts'
import { type Shared, cachedHosts, sharedMark } from './shared-read.ts'
import type { HostResult } from '../monitors/forge.ts'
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
export type PrForge = Pick<Forge, 'host' | 'project' | 'cli' | 'problem'> & {
  me(): Promise<string>
  snapshot(n: number): Promise<Snap>
}

// A branch name in an API path: escaped, but its slashes kept, as GitHub's
// compare takes them.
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
    if (snap.state !== 'open') return snap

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

  // Check runs, outside CI statuses, and workflow runs waiting for a
  // maintainer, as jobs.
  async checks(sha: unknown): Promise<Job[]> {
    const checks = (await this.pages(`${this.repo()}/commits/${show(sha)}/check-runs`, 'check_runs')).map(c => this.check(c))
    // The combined status gives its first 30. A commit with more is read
    // whole, or a red one past them would pass for green.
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
        // Each status posted has its own id: a run again on this head is told again.
        run: filled(id) ? show(id) : '',
        name: context,
        group: context,
        job: context,
        status: state,
        url: show(opt(s, 'target_url', '')),
        waited: state === 'pending' ? ageMinutes(opt(s, 'created_at')) : 0,
        started: opt(s, 'created_at'),
        finished: state !== 'pending' ? opt(s, 'updated_at') : null,
        allow_failure: false,
      })
    }
    // A run waiting for first-time-contributor approval has no check runs
    // yet. A workflow run still going whose jobs have no check runs yet keeps
    // the head from reading as finished on the checks seen so far.
    const runs = items(opt(await this.api(`${this.repo()}/actions/runs?head_sha=${show(sha)}&per_page=100`), 'workflow_runs', []), 'workflow_runs')
    this.runsOpen = runs.some(r => !['completed', 'action_required'].includes(opt(r, 'status') as string))
    for (const r of runs) {
      // GitHub says so in the conclusion, with the status completed.
      if (opt(r, 'conclusion') === 'action_required' || need(r, 'status') === 'action_required') {
        checks.push({ id: `run:${show(need(r, 'id'))}`, name: `workflow ${show(need(r, 'name'))} (action required)`, status: 'manual', url: show(need(r, 'html_url')), waited: 0, allow_failure: false })
      }
    }
    return checks
  }

  // Every comment in the review threads on the diff, resolved or not.
  async threadComments(n: number): Promise<Comment[]> {
    const comments: Comment[] = []
    for (const t of await this.reviewThreads(n)) {
      const line = opt(t, 'line') || opt(t, 'originalLine')
      for (const c of items(need(need(t, 'comments'), 'nodes'), 'comments')) {
        const author = opt(c, 'author', {})
        // GraphQL drops the "[bot]" suffix that REST logins carry.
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

  // [comments, reviews]: the conversation's comments and review summaries,
  // then the approvals and change requests. Neither can be resolved, so
  // they always count as open.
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
    // -F types numbers. -f keeps a cursor a string.
    for (const [k, v] of fields) cmd.push(typeof v === 'number' && Number.isInteger(v) ? '-F' : '-f', `${k}=${show(v)}`)
    return need(parseJson(await this.call(cmd)), 'data')
  }

  // Resolved state exists only in GraphQL, not on the REST comments API.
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
    if (state !== 'open') return snap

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
}

export const makeForge: Make = (kind, host, project) => (kind === 'github' ? new PrGitHub(host, project, LOG) : new PrGitLab(host, project, LOG))

// [forge, number] of a PR or MR link, or null.
export function prUrl(url: string): [PrGitHub | PrGitLab, number] | null {
  const p = parsePrUrl(url)
  return p ? [forgeFor(makeForge, p.repo) as PrGitHub | PrGitLab, p.number] : null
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
    state.resolved = new Set(Array.isArray(state.resolved) ? state.resolved : [])
  }
  return state
}

export function savePrState(path: string, state: PrState): void {
  const rest = Object.fromEntries(Object.entries(state).filter(([k]) => k !== 'resolved' && k !== UPGRADED))
  saveState(path, { ...rest, resolved: state.resolved ?? new Set() }, [...SETS, 'resolved'])
}

// What tells one run of a check from another of the same id (a commit status
// posted again), or ''.
const runOf = (c: Job): string => (c.run ? `#${c.run}` : '')

export type Note = (title: string, message: string) => void

// The events one snapshot holds that `state` hasn't told yet.
export function report(snap: Snap, state: PrState, me: string, stuckAfter: number, emit: Emit, note: Note = (t, m) => void trayNote(t, m, LOG)): void {
  const sha = textIn(snap.sha, 'the head sha')
  const sh = sha.slice(0, 8)
  // Stages already finished when a head is first seen are not news.
  const fresh = (state.sha ?? null) !== sha
  const groups = stages(snap.checks)
  const line = progress(groups)
  const tail = line ? ` | ${line}` : ''

  if (filled(state.sha) && state.sha !== sha) emit('push', `head moved to ${sh}`)
  state.sha = sha
  // A conflict told for the last head says nothing of this one. Kept, a
  // rebase pushed while the base moved on again would conflict with no word:
  // the host is often still working out the new head's state on the first
  // poll after it, so the clean state between the two is never seen.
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
    // [lagging, rebase, behind, head] as last told. Told again while it
    // stays behind, whenever it falls further behind or its head moves (a
    // push landed, but the base had moved on meanwhile): each time the
    // babysitter rebases onto the newest base, and its new push replaces
    // the one waiting. A state from before the last two counts as told now.
    const prev = Array.isArray(state.lagging) ? state.lagging : []
    const [wasLagging = false, wasRebase = false] = prev
    const toldBehind = prev.length >= 4 ? prev[2] : behind
    const toldSha = prev.length >= 4 ? prev[3] : sha
    const flipped = lagging !== wasLagging || rebase !== wasRebase
    const further = lagging && (Number(behind ?? 0) > Number(toldBehind ?? 0) || sha !== toldSha)
    if (lagging && (flipped || further)) emit('behind', `${show(snap.branch)} is ${show(behind)} commit(s) behind ${show(snap.base)}${filled(rebase) ? ', and the host requires a rebase before merge' : ''}`)
    state.lagging = [lagging, rebase, behind, sha]
  }

  const blocking = snap.checks.filter(c => !c.allow_failure)
  for (const c of snap.checks) {
    let tag: string | null = null
    if (c.status === 'failed') tag = 'failed'
    else if (c.status === 'manual' && !c.allow_failure) tag = 'manual'
    if (tag && once(state, `${sha}:${show(c.id)}${runOf(c)}:${c.status}`)) {
      const optional = c.allow_failure ? ' (allowed to fail)' : ''
      emit(tag, `${c.name}${optional} id=${show(c.id)} ${c.url}${tail}`)
    }
    if (c.status === 'pending' && c.waited >= stuckAfter && once(state, `${sha}:${show(c.id)}:stuck`)) {
      emit('stuck', `${c.name} has waited ${Math.trunc(c.waited)} min for a runner id=${show(c.id)} ${c.url}${tail}`)
    }
  }

  const finished = blocking.length > 0 && !blocking.some(c => UNFINISHED.has(c.status)) && !filled(snap.runs_open)
  for (const g of groups) {
    // The pipeline event carries the last stages, so they are not sent twice.
    if (g.done && once(state, `${sha}:stage:${g.name}`) && !(fresh || finished)) {
      emit('stage', `${g.name} ${g.status} for ${sh} | ${progress(groups, g.name)}`)
      if (settings()['prBabysit.notifyStage']) note(`${show(snap.branch)}: ${g.name} ${g.status}`, progress(groups, g.name))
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
          .map(c => `${show(c.id)}${runOf(c)}=${c.status}`)
          .sort()
          .join('\n'),
        'utf8',
      )
      .digest('hex')
      .slice(0, 12)
    if (once(state, `${sha}:pipeline:${result}:${blocking.length}:${runs}`)) {
      const detail = names.length ? `: ${names.join(', ')}` : ''
      emit('pipeline', `${result} for ${sh}${duration(blocking)}, ${names.length} of ${blocking.length} checks ${names.length ? result : 'failed'}${detail}${tail}`)
    }
  }

  for (const r of snap.reviews) {
    if (r.author !== me && once(state, `review:${show(r.id)}`)) emit('review', `@${show(r.author)} ${show(r.state)} ${show(r.url)}`)
  }

  // A resolved thread's comments, when first seen, are kept aside: told if
  // it's reopened, not now. One added to a thread seen before is news even
  // while it's resolved, as a reply to a resolved thread doesn't reopen it.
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

// ------------------------------------------------------------ the clone

// The clone's remote for the PR's repo, or null.
export async function findRemote(forge: Pick<Forge, 'host' | 'project'>, cwd: string, git: (cwd: string) => Promise<string> = c => callFor(LOG)(['git', 'remote', '-v'], c)): Promise<string | null> {
  let out: string
  try {
    out = await git(cwd)
  } catch (err) {
    if (err instanceof ApiError || err instanceof AuthError || isSystemError(err)) return null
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
    if (words.length < 2) throw new ShapeError(`git remote -v gave a line without a URL: ${JSON.stringify(line)}`)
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
      writeAtomic(holderPath(base), JSON.stringify({ session, pid: process.pid }))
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
// While dominusd's mark for the PR stays as it was, the PR is still read
// from the host this often: a job's wait for a runner grows with no mark
// moving, and a status posted again with the same state moves none.
export const FULL_READ_S = 300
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
  // Stand-ins for tests.
  parseUrl?: (url: string) => [PrForge, number] | null
  findRemote?: (forge: PrForge, cwd: string) => Promise<string | null>
  preflight?: boolean
  takeLock?: (base: string, session: string) => Promise<Held | object | null>
  outcomes?: (forge: PrForge, n: number, session: string, tell: Tell) => Outcome[]
  note?: Note
  hosts?: () => readonly HostResult[]
  now?: () => number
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
  // dominusd's mark for the PR when this watch last read it, and when that
  // was. null reads it at the next poll.
  mark: string | null = null
  readAt = 0
  // Whether the last poll had a mark ('shared') or why not, to log a change.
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
    const fork = filled(snap.fork) ? ' (from a fork)' : ''
    const open = snap.comments.filter(c => !filled(c.resolved) && c.author !== this.me).length
    const saved = Object.keys(notes).length ? ` | saved: ${showNotes(notes)}` : ''
    this.emit(
      'watch',
      `${filled(this.state.sha) ? 'resumed' : 'attached'} ${show(snap.url)} "${flat(snap.title, 80)}", branch ${show(snap.branch)}${fork} -> ${show(snap.base)}, head ${show(snap.sha)}, remote ${this.remote}, ${open} open comment(s), polling every ${this.args.interval}s${saved}`,
    )
    this.attached = true
    // Where the PR merges into, so a push lists only its own commits.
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

  // dominusd's mark for the PR, or why there's none. A change between the
  // two is logged: it's how often the host is asked.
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

  tellSettings(): void {
    const now = babysitSettings()
    if (this.args.once || now === this.said) return
    this.said = now
    this.emit('settings', now)
  }

  // One poll and its events: the exit code once the watch is over (merged,
  // closed, or the login refused), else null. While dominusd's mark for the
  // PR is the one it had at this watch's last read, the PR isn't read from
  // the host again until FULL_READ_S has passed.
  async pollOnce(): Promise<number | null> {
    const shared = this.args.once ? null : this.sharedRead()
    const mark = shared && 'mark' in shared ? shared.mark : null
    if (this.attached && mark !== null && mark === this.mark && this.now() - this.readAt < FULL_READ_S * 1000) {
      this.tellSettings()
      if (this.log.enabled('debug')) this.log.debug('poll skipped', { mark })
      return null
    }
    try {
      const started = performance.now()
      const snap = await this.forge.snapshot(this.n)
      if (this.log.enabled('debug')) this.log.debug('poll done', { ms: Math.round(performance.now() - started), sha: snap.sha, state: snap.state, mark })
      if (!this.attached) this.attach(snap)
      this.tellSettings()
      report(snap, this.state, this.me, this.args.stuckAfter, this.emit, this.deps.note)
      if (this.path) savePrState(this.path, this.state)
      // Only a whole poll counts: one whose events or saved state keep
      // failing (a full disk) reaches [error] like a failed call.
      this.failures = 0
      this.mark = mark
      this.readAt = this.now()
      if (snap.state !== 'open') return this.end(snap)
    } catch (err) {
      this.mark = null
      if (err instanceof AuthError) {
        this.emit('auth', `${loginHint(this.forge.cli, this.forge.host)} (${err.message})`)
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
      expired = expire(prKey(this.forge, this.n), show(snap.state))
    } catch (err) {
      if (!isSystemError(err)) throw err
      this.log.warn('proposals not expired', errFields(err))
    }
    this.emit(show(snap.state), show(snap.url))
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
      if (settled.some(one => one.ran)) {
        // Read from the host: dominusd's read may not show the change yet.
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
        if (err instanceof NotesError) throw fail(sp, err.message)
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
