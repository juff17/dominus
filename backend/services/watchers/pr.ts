import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'

import { ApiError, AuthError, CLI, loginHint, parsePrUrl, parseRemote, quote } from '../../core/forge.ts'
import { writeAtomic } from '../../core/json.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { type Spec, fail, parse } from './args.ts'
import { type Notes, NotesError, type Outcome, type Tell, expire, loadNotes, notesPath, outcomes, prBase, prKey, setNotes, showNotes, supersede } from './babysit.ts'
import { cli, sessionOr } from './cli.ts'
import { type Forge, GitHub, GitLab, type Job, type Make, UNFINISHED, ageMinutes, callFor, duration, forgeFor, progress, stages } from './forge.ts'
import { ShapeError, filled, isDict, items, need, opt, parseJson, show, textIn } from './reply.ts'
import { type Shared, cachedHosts, sharedMark } from './shared-read.ts'
import type { HostResult } from '../monitors/forge.ts'
import { type Git, cleanBabysitWorktree, worktreeLine } from '../merge-cleanup.ts'
import { runSync } from '../../core/proc.ts'
import type { Rule } from '../../settings/rows.ts'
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
export const COMMAND = 'dominus-watch-pr'
const ENTRY = 'services/watchers/pr.ts'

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

export type PrForge = Pick<Forge, 'host' | 'project' | 'cli' | 'problem'> & {
  me(): Promise<string>
  snapshot(n: number): Promise<Snap>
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
        waited: state === 'pending' ? ageMinutes(opt(s, 'created_at')) : 0,
        started: opt(s, 'created_at'),
        finished: state !== 'pending' ? opt(s, 'updated_at') : null,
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

export function prUrl(url: string): [PrGitHub | PrGitLab, number] | null {
  const p = parsePrUrl(url)
  return p ? [forgeFor(makeForge, p.repo) as PrGitHub | PrGitLab, p.number] : null
}

const PUSHED: Record<string, string> = {
  ask: 'its push waits for approval',
  agent: 'approve its push yourself once it is right',
  auto: 'its push goes out without asking',
}
const REBASE: Record<string, string> = {
  off: "clean rebase off: don't rebase a branch that is only behind",
  on: 'clean rebase on: rebase whenever the branch is behind its base',
}
const CONFLICT: Record<string, string> = {
  off: 'conflicted rebase off: on a conflict abort the rebase and leave it to the user',
  on: 'conflicted rebase on: resolve conflicts',
}
const rebaseLine = (words: Record<string, string>, v: string): string => (v === 'off' ? words.off : `${words.on} (${PUSHED[v] ?? PUSHED.ask})`)
const REPLY: Record<string, string> = {
  off: 'replies off: never propose replies, keep them for the briefing',
  draft: 'replies drafted: propose each reply for approval',
  agent: "replies yours to approve: propose each reply, then approve it yourself once it's right",
  post: 'replies posted: propose each reply, it posts without asking',
}

const RULE: Record<string, string> = {
  fix: 'address without asking',
  ask: 'ask before fixing',
  reply: 'reply only, no fix',
  ignore: 'ignore, no fix and no reply',
}

function commentRules(rules: readonly Rule[]): string {
  const known = rules.filter(r => RULE[r.action])
  if (!known.length) return ''
  return `comment rules, first match wins: ${known.map((r, i) => `${i + 1}. ${r.match.authors.join(' ')}: ${RULE[r.action]}`).join('; ')}`
}

export function babysitSettings(): string {
  const s = settings()
  return [
    s['prBabysit.autoFix'] ? 'auto-fix on' : 'auto-fix off: ask before fixing any comment',
    rebaseLine(REBASE, s['approvals.rebase']),
    rebaseLine(CONFLICT, s['approvals.rebaseConflict']),
    REPLY[s['approvals.reply']] ?? REPLY.draft,
    commentRules(s['prBabysit.commentRules']),
  ]
    .filter(Boolean)
    .join(', ')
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

const runOf = (c: Job): string => (c.run ? `#${c.run}` : '')

export type Note = (title: string, message: string) => void

export function report(snap: Snap, state: PrState, me: string, stuckAfter: number, emit: Emit, note: Note = (t, m) => void trayNote(t, m, LOG)): void {
  const sha = textIn(snap.sha, 'the head sha')
  const sh = sha.slice(0, 8)
  const fresh = (state.sha ?? null) !== sha
  const groups = stages(snap.checks)
  const line = progress(groups)
  const tail = line ? ` | ${line}` : ''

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
    if (g.done && once(state, `${sha}:stage:${g.name}`) && !(fresh || finished)) {
      emit('stage', `${g.name} ${g.status} for ${sh} | ${progress(groups, g.name)}`)
      if (settings()['prBabysit.notifyStage']) note(`${show(snap.branch)}: ${g.name} ${g.status}`, progress(groups, g.name))
    }
  }
  if (finished) {
    const failed = blocking.filter(c => c.status === 'failed').map(c => c.name)
    const canceled = blocking.filter(c => c.status === 'canceled').map(c => c.name)
    const [result, names] = failed.length ? ['failed', failed] : canceled.length ? ['canceled', canceled] : ['passed', []]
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

export async function findRemote(forge: Pick<Forge, 'host' | 'project'>, cwd: string, git: (cwd: string) => Promise<string> = c => callFor(LOG)(['git', 'remote', '-v'], c)): Promise<string | null> {
  let out: string
  try {
    out = await git(cwd)
  } catch (err) {
    if (err instanceof ApiError || err instanceof AuthError || isSystemError(err)) return null
    throw err
  }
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
  return byPath.size === 1 ? [...byPath][0] : null
}

export const TAKEOVER_S = 10

export const holderPath = (base: string): string => `${base}.lock-holder`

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

export const APPROVAL_CHECK = 2
export const FULL_READ_S = 300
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
}

const GIT_MS = 30_000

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

  tellSettings(): void {
    const now = babysitSettings()
    if (this.args.once || now === this.said) return
    this.said = now
    this.emit('settings', now)
  }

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
      const was = this.state.sha ?? null
      report(snap, this.state, this.me, this.args.stuckAfter, this.emit, this.deps.note)
      if (this.path) savePrState(this.path, this.state)
      if (snap.state === 'open' && filled(was) && was !== snap.sha) this.supersede(textIn(snap.sha, 'the head sha'))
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
      if (!isRetryable(err)) throw err
      this.failures++
      pollFailed(this.emit, this.log, this.failures, this.errorAfter, err)
    }
    return null
  }

  supersede(head: string): void {
    let gone: string[] = []
    try {
      gone = supersede(prKey(this.forge, this.n), head)
    } catch (err) {
      if (!isSystemError(err)) throw err
      this.log.warn('proposals not superseded', errFields(err))
      return
    }
    if (!gone.length) return
    this.emit('superseded', `withdrew ${gone.length} waiting approval(s) for an older head's pipeline: ${gone.join(', ')}`)
    this.log.info('proposals superseded', { head, gone: gone.length })
  }

  end(snap: Snap): number {
    let expired: string[] = []
    try {
      expired = expire(prKey(this.forge, this.n), show(snap.state))
    } catch (err) {
      if (!isSystemError(err)) throw err
      this.log.warn('proposals not expired', errFields(err))
    }
    const worktree = snap.state === 'merged' ? this.cleanWorktree(show(snap.url)) : ''
    this.emit(show(snap.state), worktree ? `${show(snap.url)} | ${worktree}` : show(snap.url))
    this.log.info('watch ended', { state: snap.state, expired: expired.length })
    return 0
  }

  cleanWorktree(url: string): string {
    if (!this.path) return ''
    const pr = { forge: this.forge.cli === CLI.gh ? ('gh' as const) : ('gl' as const), host: this.forge.host, repo: this.forge.project, number: this.n, url, head: '' }
    const note = this.deps.note ?? ((title: string, message: string) => void trayNote(title, message, LOG))
    try {
      const outcome = cleanBabysitWorktree(pr, notesPath(this.base, this.args.session ?? ''), {
        settings,
        git: this.deps.git ?? (args => runSync(['git', ...args], { timeout: GIT_MS })),
        note: (title, message) => note(title, message),
        log: this.log,
      })
      return worktreeLine(outcome)
    } catch (err) {
      this.log.error('babysit worktree not cleaned', errFields(err))
      return ''
    }
  }

  async waitForApprovals(): Promise<void> {
    const interval = this.args.interval
    const sleep = this.deps.sleep ?? sleepS
    const tell: Tell = one => this.emit('approval', one.text)
    for (let i = 0; i < Math.max(1, Math.floor(interval / APPROVAL_CHECK)); i++) {
      const settled = this.deps.outcomes ? this.deps.outcomes(this.forge, this.n, this.args.session ?? '', tell) : approvalOutcomes(this.forge, this.n, this.args.session ?? '', tell)
      if (settled.some(one => one.ran)) {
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
      { flags: ['--set'], dest: 'set', kind: 'append', metavar: 'KEY=VALUE', help: 'save a fact for this session (lease_sha, worktree, clone, branch, remote, base, base_remote, cleanup; empty VALUE clears it), print what is saved, and exit; repeatable' },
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
