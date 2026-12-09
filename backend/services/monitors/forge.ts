// PRs & MRs from GitHub (gh) and GitLab (glab), read-only.
//
// GitHub is one GraphQL call per host. GitLab's GraphQL differs between
// versions, so it's REST: the user, two lists, then a call per MR, and more
// for its approvals, threads and jobs when they may have changed.
//
// Each PR read carries a mark that changes whenever anything a babysit's
// watcher reports on may have, so a watcher reads its PR from the host only
// when the mark moved (watchers/shared-read.ts).

import { createHash } from 'node:crypto'

import { ApiError, CLI, CallFailed, type ForgeId, type Why, failure, jsonCall } from '../../core/forge.ts'
import { list, time } from '../../core/coerce.ts'
import { type JsonRecord, isRecord, num, rec, str } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { type Runner, pool } from '../../core/proc.ts'
import { graphqlPages, restPages, withPage } from './pages.ts'

export type PipelineState = 'passed' | 'failed' | 'running' | 'pending' | 'manual' | 'canceled' | 'none'
// `job` names the failed or manual job.
export type Pipeline = { state: PipelineState; job: string; done: number; total: number }
// `required` is 0 when the host doesn't say; `waiting` is a review still
// required; `reviewers` is everyone asked or who reviewed.
export type Reviews = { approvedBy: string[]; required: number; changes: boolean; waiting: boolean; threads: number; reviewers: string[] }
export type BranchState = 'ok' | 'behind' | 'conflict' | 'unknown'
// GitHub doesn't say how far behind.
export type Branch = { state: BranchState; behind: number | null }

// `repo` is the full path (owner/name, group/sub/name); `review` is set when
// you're asked to review it or did, `asked` only while you're asked (a
// review request on GitHub, a reviewer on GitLab).
export type Pr = {
  forge: ForgeId
  host: string
  repo: string
  number: number
  url: string
  title: string
  draft: boolean
  author: string
  head: string
  base: string
  createdAt: number
  pipeline: Pipeline
  reviews: Reviews
  branch: Branch
  mine: boolean
  review: boolean
  asked: boolean
  // GitLab's: what its approvals and threads were read for (the MR's
  // updated_at, head sha and comment count) and when, and the head
  // pipeline its jobs were read for, so a refresh can reuse them.
  gitlab?: { stamp: string; at: number; pipeline: string }
  // A hash of what was read: its head and base, merge state, checks,
  // comments and reviews. '' when part of it couldn't be read.
  mark?: string
}

// A failure keeps the PRs it had before, which Monitors still shows.
export type HostResult = { forge: ForgeId; host: string; me: string; at: number; ms: number; prs: Pr[] } & ({ ok: true } | { ok: false; why: Why; err: string })

export type ForgeClient = { fetch: (forge: ForgeId, host: string, before?: HostResult) => Promise<HostResult> }

// ------------------------------------------------------------ parsing

const nodes = (v: unknown): JsonRecord[] => list(rec(v).nodes).filter(isRecord)

export const markOf = (read: unknown): string => createHash('sha1').update(JSON.stringify(read)).digest('hex').slice(0, 16)

const NO_PIPELINE: Pipeline = { state: 'none', job: '', done: 0, total: 0 }

// A failure wins, then a run waiting for a person (a deployment), then
// whatever still runs, then all passed.
type Check = { name: string; done: boolean; bad: boolean; waiting: boolean; canceled: boolean }

function githubCheck(n: JsonRecord): Check {
  if (n.__typename === 'StatusContext' || 'context' in n) {
    const state = str(n.state)
    return {
      name: str(n.context),
      done: state !== 'PENDING' && state !== 'EXPECTED',
      bad: state === 'FAILURE' || state === 'ERROR',
      waiting: false,
      canceled: false,
    }
  }
  const status = str(n.status)
  const conclusion = str(n.conclusion)
  return {
    name: str(n.name),
    done: status === 'COMPLETED',
    bad: ['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE'].includes(conclusion),
    waiting: status === 'WAITING' || conclusion === 'ACTION_REQUIRED',
    canceled: conclusion === 'CANCELLED',
  }
}

export function githubPipeline(rollup: unknown): Pipeline {
  if (!isRecord(rollup)) return NO_PIPELINE
  const checks = nodes(rollup.contexts).map(githubCheck)
  const total = checks.length
  const done = checks.filter(c => c.done).length
  const failed = checks.find(c => c.bad)
  if (failed) return { state: 'failed', job: failed.name, done, total }
  const waiting = checks.find(c => c.waiting)
  if (waiting) return { state: 'manual', job: waiting.name, done, total }
  if (done < total) return { state: 'running', job: '', done, total }
  if (total && checks.every(c => c.canceled || !c.done)) return { state: 'canceled', job: '', done, total }
  if (total) return { state: 'passed', job: '', done, total }
  return str(rollup.state) === 'PENDING' ? { state: 'pending', job: '', done, total } : NO_PIPELINE
}

function githubBranch(pr: JsonRecord): Branch {
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') return { state: 'conflict', behind: null }
  if (pr.mergeStateStatus === 'BEHIND') return { state: 'behind', behind: null }
  if (pr.mergeable === 'MERGEABLE') return { state: 'ok', behind: null }
  return { state: 'unknown', behind: null }
}

function githubReviews(pr: JsonRecord): Reviews {
  const reviews = nodes(pr.latestOpinionatedReviews).map(r => ({ state: str(r.state), who: str(rec(r.author).login) }))
  const asked = nodes(pr.reviewRequests).map(r => {
    const who = rec(r.requestedReviewer)
    return str(who.login) || str(who.slug)
  })
  const approvedBy = reviews.filter(r => r.state === 'APPROVED').map(r => r.who)
  return {
    approvedBy,
    required: 0,
    changes: pr.reviewDecision === 'CHANGES_REQUESTED' || reviews.some(r => r.state === 'CHANGES_REQUESTED'),
    waiting: pr.reviewDecision === 'REVIEW_REQUIRED',
    threads: nodes(pr.reviewThreads).filter(t => t.isResolved === false).length,
    reviewers: [...new Set([...asked, ...reviews.map(r => r.who)].filter(Boolean))],
  }
}

function githubPr(n: JsonRecord, host: string): Pr | null {
  const number = num(n.number)
  const url = str(n.url)
  if (!number || !url) return null
  const commit = rec(rec(nodes(n.commits)[0]).commit)
  return {
    forge: 'gh',
    host,
    repo: str(rec(n.repository).nameWithOwner),
    number,
    url,
    title: str(n.title),
    draft: n.isDraft === true,
    author: str(rec(n.author).login),
    head: str(n.headRefName),
    base: str(n.baseRefName),
    createdAt: time(n.createdAt),
    pipeline: githubPipeline(commit.statusCheckRollup),
    reviews: githubReviews(n),
    branch: githubBranch(n),
    mine: false,
    review: false,
    asked: false,
    // The whole node, its later pages of threads and checks included.
    mark: markOf(n),
  }
}

// A PR can come back from more than one search.
function merge(into: Map<string, Pr>, prs: (Pr | null)[], ...flags: ('mine' | 'review' | 'asked')[]): void {
  for (const pr of prs) {
    if (!pr) continue
    const had = into.get(pr.url) ?? pr
    for (const flag of flags) had[flag] = true
    into.set(pr.url, had)
  }
}

export function parseGithub(json: unknown, host: string): { me: string; prs: Pr[] } | null {
  const data = rec(rec(json).data)
  if (!isRecord(data.viewer)) return null
  const out = new Map<string, Pr>()
  merge(out, nodes(data.mine).map(n => githubPr(n, host)), 'mine')
  merge(out, nodes(data.review).map(n => githubPr(n, host)), 'review', 'asked')
  merge(out, nodes(data.reviewed).map(n => githubPr(n, host)), 'review')
  return { me: str(data.viewer.login), prs: [...out.values()] }
}

const GL_RUNNING = new Set(['running', 'pending', 'created', 'preparing', 'waiting_for_resource', 'scheduled'])
const GL_DONE = new Set(['success', 'failed', 'canceled'])

export function gitlabPipeline(pipeline: unknown, jobs: unknown): Pipeline {
  if (!isRecord(pipeline)) return NO_PIPELINE
  const status = str(pipeline.status)
  const all = list(jobs)
    .filter(isRecord)
    .map(j => ({ name: str(j.name), status: str(j.status), optional: j.allow_failure === true }))
  const counted = all.filter(j => j.status !== 'manual' && j.status !== 'skipped')
  const done = counted.filter(j => GL_DONE.has(j.status)).length
  const total = counted.length
  if (status === 'success') return { state: 'passed', job: '', done, total }
  if (status === 'failed') {
    const job = all.find(j => j.status === 'failed' && !j.optional) ?? all.find(j => j.status === 'failed')
    return { state: 'failed', job: job?.name ?? '', done, total }
  }
  if (status === 'canceled') return { state: 'canceled', job: '', done, total }
  const manual = all.find(j => j.status === 'manual')
  if (status === 'manual' || (manual && !all.some(j => j.status === 'running'))) return { state: 'manual', job: manual?.name ?? '', done, total }
  if (status === 'running') return { state: 'running', job: '', done, total }
  if (GL_RUNNING.has(status)) return { state: 'pending', job: '', done, total }
  return NO_PIPELINE
}

// Each part is null when its call failed, which leaves that part unknown
// rather than the MR out.
export type GitlabDetail = { mr: unknown; approvals: unknown; discussions: unknown; jobs: unknown }

const unresolved = (discussions: unknown): number =>
  list(discussions).filter(d => list(rec(d).notes).some(n => isRecord(n) && n.resolvable === true && n.resolved === false)).length

function gitlabBranch(mr: JsonRecord, detail: JsonRecord): Branch {
  const conflicts = detail.has_conflicts ?? mr.has_conflicts
  const status = str(detail.detailed_merge_status || mr.detailed_merge_status)
  if (conflicts === true || status === 'conflict') return { state: 'conflict', behind: null }
  const behind = typeof detail.diverged_commits_count === 'number' ? detail.diverged_commits_count : null
  if ((behind ?? 0) > 0 || status === 'need_rebase') return { state: 'behind', behind }
  return behind === 0 || status === 'mergeable' ? { state: 'ok', behind: 0 } : { state: 'unknown', behind }
}

export function gitlabPr(item: unknown, more: GitlabDetail, host: string): Pr | null {
  const mr = rec(item)
  const number = num(mr.iid)
  const url = str(mr.web_url)
  if (!number || !url) return null
  const detail = rec(more.mr)
  const approvals = rec(more.approvals)
  const full = str(rec(mr.references).full)
  const repo = full.includes('!') ? full.slice(0, full.lastIndexOf('!')) : (url.match(/^https?:\/\/[^/]+\/(.+?)\/-\/merge_requests\//)?.[1] ?? '')
  const approvedBy = list(approvals.approved_by).map(a => str(rec(rec(a).user).username)).filter(Boolean)
  const status = str(detail.detailed_merge_status || mr.detailed_merge_status)
  return {
    forge: 'gl',
    host,
    repo,
    number,
    url,
    title: str(mr.title),
    draft: mr.draft === true || mr.work_in_progress === true,
    author: str(rec(mr.author).username),
    head: str(mr.source_branch),
    base: str(mr.target_branch),
    createdAt: time(mr.created_at),
    pipeline: gitlabPipeline(detail.head_pipeline ?? null, more.jobs),
    reviews: {
      approvedBy,
      required: num(approvals.approvals_required),
      changes: status === 'requested_changes',
      waiting: num(approvals.approvals_left) > 0,
      threads: unresolved(more.discussions),
      reviewers: [...new Set([...list(mr.reviewers).map(r => str(rec(r).username)), ...approvedBy].filter(Boolean))],
    },
    branch: gitlabBranch(mr, detail),
    mine: false,
    review: false,
    asked: false,
  }
}

// ------------------------------------------------------------ fetching

// Each search, a PR's review threads and its head commit's checks are
// connections, followed page by page (pageInfo) up to the caps below.
// A run's databaseId and a status's createdAt are only for the mark: they
// tell a check run again from the run before it, which a watcher tells too.
const CHECK_FIELDS = `__typename
    ... on CheckRun { databaseId name status conclusion }
    ... on StatusContext { context state createdAt }`
const PAGE_INFO = 'pageInfo { hasNextPage endCursor }'

// state, updatedAt, the head and base commits and the two counts are only
// for the mark: a merge or close the search hasn't caught up with yet, a
// push, the base moving on, and a new comment, reply or review.
const PR_FRAGMENT = `fragment pr on PullRequest {
  id number title url isDraft state createdAt updatedAt headRefName baseRefName headRefOid
  baseRef { target { oid } }
  comments { totalCount }
  reviews { totalCount }
  author { login }
  repository { nameWithOwner }
  mergeable mergeStateStatus reviewDecision
  reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } ... on Team { slug } } } }
  latestOpinionatedReviews(first: 20) { nodes { state author { login } } }
  reviewThreads(first: 100) { ${PAGE_INFO} nodes { isResolved } }
  commits(last: 1) { nodes { commit { id statusCheckRollup { state contexts(first: 100) { ${PAGE_INFO} nodes {
    ${CHECK_FIELDS}
  } } } } } }
}`

const GITHUB_QUERY = `query($mine: String!, $review: String!, $reviewed: String!) {
  viewer { login }
  mine: search(query: $mine, type: ISSUE, first: 50) { ${PAGE_INFO} nodes { ...pr } }
  review: search(query: $review, type: ISSUE, first: 50) { ${PAGE_INFO} nodes { ...pr } }
  reviewed: search(query: $reviewed, type: ISSUE, first: 50) { ${PAGE_INFO} nodes { ...pr } }
}
${PR_FRAGMENT}`

const SEARCH_PAGE = `query($q: String!, $after: String!) {
  search(query: $q, type: ISSUE, first: 50, after: $after) { ${PAGE_INFO} nodes { ...pr } }
}
${PR_FRAGMENT}`

const THREADS_PAGE = `query($id: ID!, $after: String!) {
  node(id: $id) { ... on PullRequest { reviewThreads(first: 100, after: $after) { ${PAGE_INFO} nodes { isResolved } } } }
}`

const CHECKS_PAGE = `query($id: ID!, $after: String!) {
  node(id: $id) { ... on Commit { statusCheckRollup { contexts(first: 100, after: $after) { ${PAGE_INFO} nodes {
    ${CHECK_FIELDS}
  } } } } }
}`

// Pages read at most: 200 PRs a search, 500 threads a PR, 500 checks a commit.
export const GITHUB_PAGES = { search: 4, threads: 5, checks: 5 }
// GitLab's lists and an MR's threads and jobs, 100 a page. Every MR costs
// at least one call a refresh, four at a time, so a list stops at one page
// to keep a refresh well inside the 15 seconds between them.
export const GITLAB_PAGES = { mrs: 1, discussions: 5, jobs: 5 }
const PER = 100
// An MR's approvals and threads are reused while it's unchanged, but read
// again at least this often: an approval may not touch updated_at.
export const GITLAB_REUSE_MS = 5 * 60_000
// Its head pipeline still runs, so its jobs say how far it got.
const GL_MOVING = new Set(['running', 'pending', 'created', 'preparing', 'waiting_for_resource', 'scheduled'])

const SEARCHES = {
  mine: 'is:pr is:open archived:false author:@me',
  review: 'is:pr is:open archived:false review-requested:@me',
  reviewed: 'is:pr is:open archived:false reviewed-by:@me -author:@me',
}

const graphqlArgs = (host: string, query: string, vars: Record<string, string>): string[] => [
  'api',
  'graphql',
  '--hostname',
  host,
  // mergeStateStatus was a preview; the header is harmless where it isn't.
  '-H',
  'Accept: application/vnd.github.merge-info-preview+json',
  '-f',
  `query=${query}`,
  ...Object.entries(vars).flatMap(([k, v]) => ['-f', `${k}=${v}`]),
]

export const githubArgs = (host: string): string[] => graphqlArgs(host, GITHUB_QUERY, SEARCHES)

export const gitlabArgs = (host: string, path: string): string[] => ['api', '--hostname', host, path]

export type ForgeClientOptions = {
  run: Runner
  log: Pick<Logger, 'debug' | 'info' | 'warn'>
  // Per call; one that takes longer fails the host.
  timeoutMs?: number
  now?: () => number
}

export function forgeClient({ run, log, timeoutMs = 30000, now = Date.now }: ForgeClientOptions): ForgeClient {
  const json = jsonCall(run, timeoutMs)
  // A part of an MR may fail on its own (approvals need a licence on some
  // GitLabs) without failing the host.
  const maybe = async (cmd: string[]): Promise<unknown> => maybeAll(() => json(cmd), cmd)
  async function maybeAll(fn: () => Promise<unknown>, cmd?: string[]): Promise<unknown> {
    try {
      return await fn()
    } catch (err) {
      log.debug('mr part not fetched', { cmd: cmd ?? (err instanceof CallFailed ? err.cmd : undefined), err: errorMessage(err) })
      return null
    }
  }

  const gql = async (host: string, query: string, vars: Record<string, string>): Promise<JsonRecord> => rec(
    rec(await json([CLI.gh, ...graphqlArgs(host, query, vars)])).data,
  )
  const cut = (host: string, what: string, id = '') => (pages: number) => log.debug(
    'pages truncated',
    { forge: 'gh', host, what, pages, ...(id ? { id } : {}) },
  )

  // A later page that fails keeps the pages read before it, so the host's
  // PRs still show, short of what that page held.
  async function partly(host: string, what: string, id: string, pages: () => Promise<void>): Promise<void> {
    try {
      await pages()
    } catch (err) {
      const { why, err: message, fields } = failure(err)
      log.warn('pages not fetched', { forge: 'gh', host, what, ...(id ? { id } : {}), why, err: message, ...fields })
    }
  }

  // The pages after the first of each search, then of each PR's threads and
  // checks, added to the answer in place before it's parsed.
  async function githubMore(host: string, data: JsonRecord): Promise<void> {
    for (const [key, q] of Object.entries(SEARCHES))
      await partly(host, key, '', () =>
        graphqlPages(data[key], async after => (await gql(host, SEARCH_PAGE, { q, after })).search, GITHUB_PAGES.search, cut(host, key)))
    const seen = new Set<string>()
    for (const pr of Object.keys(SEARCHES).flatMap(k => nodes(data[k]))) {
      const id = str(pr.id)
      if (!id || seen.has(id)) continue
      seen.add(id)
      const url = str(pr.url)
      await partly(host, 'threads', url, () =>
        graphqlPages(
          pr.reviewThreads,
          async after => rec((await gql(host, THREADS_PAGE, { id, after })).node).reviewThreads,
          GITHUB_PAGES.threads,
          cut(host, 'threads', url),
        ))
      const commit = rec(nodes(pr.commits)[0]?.commit)
      const rollup = rec(commit.statusCheckRollup)
      const commitId = str(commit.id)
      if (commitId)
        await partly(host, 'checks', url, () =>
          graphqlPages(
            rollup.contexts,
            async after => rec(rec((await gql(host, CHECKS_PAGE, { id: commitId, after })).node).statusCheckRollup).contexts,
            GITHUB_PAGES.checks,
            cut(host, 'checks', url),
          ))
    }
  }

  // A GraphQL answer with errors beside its data (a PR in an org that wants
  // SSO the token hasn't, a team review it can't see): gh exits 1, but the
  // data is there, the forbidden nodes null. Taken, and the errors logged.
  async function partial(cmd: string[]): Promise<unknown> {
    try {
      return await json(cmd)
    } catch (err) {
      if (!(err instanceof CallFailed) || !err.out.trim()) throw err
      let answer: unknown
      try {
        answer = JSON.parse(err.out)
      } catch {
        throw err
      }
      if (!isRecord(rec(rec(answer).data).viewer)) throw err
      const errors = Array.isArray(rec(answer).errors) ? (rec(answer).errors as unknown[]) : []
      log.warn('graphql answered in part', { cmd: cmd.slice(0, 4), err: errors.map(e => String(rec(e).message ?? rec(e).type ?? '')).slice(0, 3).join('; ') })
      return answer
    }
  }

  async function github(host: string): Promise<{ me: string; prs: Pr[] }> {
    const cmd = [CLI.gh, ...githubArgs(host)]
    const answer = await partial(cmd)
    const data = rec(rec(answer).data)
    if (isRecord(data.viewer)) await githubMore(host, data)
    const parsed = parseGithub(answer, host)
    if (!parsed) throw new ApiError('not a GraphQL answer', 'failed', cmd, 0)
    return parsed
  }

  async function gitlab(host: string, before?: HostResult): Promise<{ me: string; prs: Pr[] }> {
    const api = (path: string) => [CLI.gl, ...gitlabArgs(host, path)]
    const cutGl = (what: string, id = '') => (pages: number) => log.debug('pages truncated', { forge: 'gl', host, what, pages, ...(id ? { id } : {}) })
    // Every page of a list, up to `most`.
    const pages = (path: string, most: number, what: string, id = '') =>
      restPages(async page => list(await json(api(withPage(path, PER, page)))), PER, most, cutGl(what, id))
    const me = str(rec(await json(api('user'))).username)
    const mine = await pages('merge_requests?scope=created_by_me&state=opened', GITLAB_PAGES.mrs, 'mine')
    const asked = me ? await pages(`merge_requests?scope=all&state=opened&reviewer_username=${encodeURIComponent(me)}`, GITLAB_PAGES.mrs, 'review') : []
    const flags = new Map<string, { item: unknown; mine: boolean; review: boolean }>()
    for (const [items, flag] of [
      [mine, 'mine'],
      [asked, 'review'],
    ] as const)
      for (const item of items) {
        const key = `${num(rec(item).project_id)}!${num(rec(item).iid)}`
        const had = flags.get(key) ?? { item, mine: false, review: false }
        had[flag] = true
        flags.set(key, had)
      }
    const prev = new Map((before?.prs ?? []).map(p => [p.url, p]))
    const prs = await pool([...flags.values()], 4, async ({ item, mine, review }): Promise<Pr | null> => {
      const it = rec(item)
      const base = `projects/${num(it.project_id)}/merge_requests/${num(it.iid)}`
      const url = str(it.web_url)
      // The MR itself is read every time: its pipeline, conflicts and how
      // far behind it is change without the MR changing.
      const stamp = [it.updated_at, it.sha, it.user_notes_count].map(v => String(v ?? '')).join(' ')
      const had = prev.get(url)
      const reuse = had?.gitlab?.stamp === stamp && now() - had.gitlab.at < GITLAB_REUSE_MS ? had : null
      const [mr, approvals, discussions] = await Promise.all([
        maybe(api(`${base}?include_diverged_commits_count=true`)),
        reuse ? null : maybe(api(`${base}/approvals`)),
        reuse ? null : maybeAll(() => pages(`${base}/discussions`, GITLAB_PAGES.discussions, 'discussions', url)),
      ])
      const pipeline = rec(rec(mr).head_pipeline)
      const status = str(pipeline.status)
      const pipelineKey = pipeline.id ? [pipeline.id, status, pipeline.updated_at].map(v => String(v ?? '')).join(' ') : ''
      // A green pipeline's jobs say nothing the MR doesn't, so they aren't
      // asked; nor are a finished one's again.
      const green = !pipeline.id || status === 'success'
      const sameJobs = had?.gitlab?.pipeline === pipelineKey && !GL_MOVING.has(status)
      const jobsPath = `projects/${num(it.project_id)}/pipelines/${num(pipeline.id)}/jobs`
      const jobs = green || sameJobs ? null : await maybeAll(() => pages(jobsPath, GITLAB_PAGES.jobs, 'jobs', url))
      const pr = gitlabPr(item, { mr, approvals, discussions, jobs }, host)
      if (!pr) return null
      // A part whose call failed keeps what the last refresh read, rather
      // than reading as no approvals and no threads.
      const fresh = {
        ...pr.reviews,
        ...(approvals === null && had ? { approvedBy: had.reviews.approvedBy, required: had.reviews.required, waiting: had.reviews.waiting } : {}),
        ...(discussions === null && had ? { threads: had.reviews.threads } : {}),
      }
      const { approvedBy, required, waiting, threads } = reuse?.reviews ?? fresh
      const reviews = { ...pr.reviews, approvedBy, required, waiting, threads, reviewers: [...new Set([...pr.reviews.reviewers, ...approvedBy])] }
      // A part that failed this time isn't kept (no stamp, no pipeline), so
      // the next refresh asks for it again.
      const partsRead = mr !== null && (reuse !== null || (approvals !== null && discussions !== null))
      const jobsRead = mr !== null && (green || sameJobs || jobs !== null)
      const gitlab = {
        stamp: partsRead ? stamp : '',
        at: reuse?.gitlab?.at ?? now(),
        pipeline: jobsRead ? pipelineKey : '',
      }
      // The MR itself unread, its pipeline and branch aren't known: what the
      // last read had stands, rather than "no pipeline" and "up to date".
      if (mr === null) return { ...pr, ...(had ? { pipeline: had.pipeline, branch: had.branch } : {}), reviews, mine, review, asked: review, gitlab, mark: '' }
      const shown = sameJobs && !green && had ? had.pipeline : pr.pipeline
      // The approvals are read again at least every GITLAB_REUSE_MS, so an
      // approval that left updated_at alone still moves the mark. The jobs
      // count as they finish, which the pipeline's own fields may not show.
      const detail = rec(mr)
      const mark = markOf([stamp, detail.detailed_merge_status, detail.has_conflicts, detail.diverged_commits_count, pipelineKey, shown, [...approvedBy].sort(), threads])
      // GitLab's only review list is the MRs you're a reviewer on.
      return { ...pr, pipeline: shown, reviews, mine, review, asked: review, gitlab, mark }
    })
    return { me, prs: prs.filter((p): p is Pr => p !== null) }
  }

  return {
    async fetch(forge, host, before) {
      const started = now()
      log.debug('prs fetch started', { forge, host })
      try {
        const { me, prs } = forge === 'gh' ? await github(host) : await gitlab(host, before)
        const ms = now() - started
        log.debug('prs fetched', { forge, host, ms, prs: prs.length, mine: prs.filter(p => p.mine).length, review: prs.filter(p => p.review).length })
        return { forge, host, me, at: now(), ms, prs, ok: true }
      } catch (err) {
        const ms = now() - started
        const { why, err: message, fields } = failure(err)
        log.warn('prs not fetched', { forge, host, ms, why, err: message, ...fields })
        // Missing or auth shows no rows; any other failure keeps the old ones.
        const prs = why === 'failed' ? (before?.prs ?? []) : []
        return { forge, host, me: before?.me ?? '', at: before?.at ?? 0, ms, prs, ok: false, why, err: message }
      }
    },
  }
}
