import { createHash } from 'node:crypto'

import { ApiError, CLI, CallFailed, ForgeId, MERGE_REF, Why, failure, jsonCall, keepsData, listOf } from '../../core/forge.ts'
import { list, time } from '../../core/coerce.ts'
import { type JsonRecord, isRecord, maybeNum, num, rec, str } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { type Runner, pool } from '../../core/proc.ts'
import { sameLogin } from '../../settings/automations.ts'
import { type Pipeline, githubPipeline, gitlabPipeline } from './checks.ts'
import { graphqlPages, restPages, withPage } from './pages.ts'
import { isMissing } from './pipe-jobs.ts'
import { type Watching, covers, othersThan, watchedSearches } from './watching.ts'

export type Reviews = { approvedBy: string[]; required: number; changes: boolean; waiting: boolean; threads: number; reviewers: string[] }
export const BranchState = { Ok: 'ok', Behind: 'behind', Conflict: 'conflict', Unknown: 'unknown' } as const
export type BranchState = (typeof BranchState)[keyof typeof BranchState]
type Branch = { state: BranchState; behind: number | null }

export type Pr = {
  forge: ForgeId
  host: string
  repo: string
  number: number
  url: string
  title: string
  draft: boolean
  author: string
  isBot?: true
  head: string
  base: string
  createdAt: number
  pipeline: Pipeline
  reviews: Reviews
  branch: Branch
  mine: boolean
  review: boolean
  asked: boolean
  watched?: true
  gitlab?: { stamp: string; at: number; pipeline: string }
  mark?: string
  sha?: string
  headPipeline?: number
}

export type HostResult = { forge: ForgeId; host: string; me: string; at: number; ms: number; prs: Pr[]; isPartial?: true } & ({ ok: true } | { ok: false; why: Why; err: string; until?: number })

const LIMITED_MS = 5 * 60_000

export type ForgeClient = { fetch: (forge: ForgeId, host: string, before?: HostResult, watching?: Watching) => Promise<HostResult> }

const nodes = (v: unknown): JsonRecord[] => list(rec(v).nodes).filter(isRecord)

const markOf = (read: unknown): string => createHash('sha1').update(JSON.stringify(read)).digest('hex').slice(0, 16)

function githubBranch(pr: JsonRecord): Branch {
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') return { state: BranchState.Conflict, behind: null }
  if (pr.mergeStateStatus === 'BEHIND') return { state: BranchState.Behind, behind: null }
  if (pr.mergeable === 'MERGEABLE') return { state: BranchState.Ok, behind: null }
  return { state: BranchState.Unknown, behind: null }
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
    forge: ForgeId.Gh,
    host,
    repo: str(rec(n.repository).nameWithOwner),
    number,
    url,
    title: str(n.title),
    draft: n.isDraft === true,
    author: str(rec(n.author).login),
    ...(rec(n.author).__typename === 'Bot' ? { isBot: true as const } : {}),
    head: str(n.headRefName),
    base: str(n.baseRefName),
    createdAt: time(n.createdAt),
    pipeline: githubPipeline(commit.statusCheckRollup),
    reviews: githubReviews(n),
    branch: githubBranch(n),
    mine: false,
    review: false,
    asked: false,
    mark: markOf(n),
    sha: str(n.headRefOid),
  }
}

const PrFlag = { Mine: 'mine', Review: 'review', Asked: 'asked' } as const
type PrFlag = (typeof PrFlag)[keyof typeof PrFlag]
function merge(into: Map<string, Pr>, prs: (Pr | null)[], ...flags: PrFlag[]): void {
  for (const pr of prs) {
    if (!pr) continue
    const had = into.get(pr.url) ?? pr
    for (const flag of flags) had[flag] = true
    into.set(pr.url, had)
  }
}

function withWatched(prs: readonly Pr[], found: readonly (Pr | null)[]): Pr[] {
  const out = new Map(prs.map(p => [p.url, p]))
  for (const pr of found) if (pr && !out.has(pr.url)) out.set(pr.url, { ...pr, watched: true })
  return [...out.values()]
}

type Lost = { mine?: boolean; asked?: boolean; review?: boolean }

function withLost(prs: readonly Pr[], before: HostResult | undefined, lost: Lost): Pr[] {
  const had = new Map((before?.prs ?? []).filter(p => !p.watched).map(p => [p.url, p]))
  const listed = new Set(prs.map(p => p.url))
  const isLost = (p: Pr): boolean => (lost.mine && p.mine) || (lost.asked && p.asked) || (lost.review && p.review && !p.asked) || false
  return [
    ...prs.map(p => (lost.asked && had.get(p.url)?.asked ? { ...p, asked: true, review: true } : p)),
    ...[...had.values()].filter(p => !listed.has(p.url) && isLost(p)).map(p => ({ ...p, mark: '', sha: '' })),
  ]
}

const githubWatched = (data: unknown, host: string): (Pr | null)[] => listOf(rec(rec(data).search).nodes, 'a search').filter(isRecord).map(n => githubPr(n, host))

export function parseGithub(json: unknown, host: string): { me: string; prs: Pr[] } | null {
  const data = rec(rec(json).data)
  if (!isRecord(data.viewer)) return null
  const out = new Map<string, Pr>()
  merge(out, nodes(data.mine).map(n => githubPr(n, host)), PrFlag.Mine)
  merge(out, nodes(data.review).map(n => githubPr(n, host)), PrFlag.Review, PrFlag.Asked)
  merge(out, nodes(data.reviewed).map(n => githubPr(n, host)), PrFlag.Review)
  merge(out, nodes(data.assigned).map(n => githubPr(n, host)), PrFlag.Review)
  return { me: str(data.viewer.login), prs: [...out.values()] }
}

type GitlabDetail = { mr: unknown; approvals: unknown; discussions: unknown; jobs: unknown }

function gitlabHead(mr: JsonRecord, detail: JsonRecord): Pick<Pr, 'sha' | 'headPipeline'> {
  const sha = str(detail.sha) || str(mr.sha)
  const pipeline = rec(detail.head_pipeline)
  const id = num(pipeline.id)
  return { sha, ...(id && sha && (pipeline.sha === sha || MERGE_REF.test(str(pipeline.ref))) ? { headPipeline: id } : {}) }
}

const unresolved = (discussions: unknown): number =>
  list(discussions).filter(d => list(rec(d).notes).some(n => isRecord(n) && n.resolvable === true && n.resolved === false)).length

function gitlabBranch(mr: JsonRecord, detail: JsonRecord): Branch {
  const conflicts = detail.has_conflicts ?? mr.has_conflicts
  const status = str(detail.detailed_merge_status || mr.detailed_merge_status)
  if (conflicts === true || status === 'conflict') return { state: BranchState.Conflict, behind: null }
  const behind = maybeNum(detail.diverged_commits_count) ?? null
  if ((behind ?? 0) > 0 || status === 'need_rebase') return { state: BranchState.Behind, behind }
  return behind === 0 || status === 'mergeable' ? { state: BranchState.Ok, behind: 0 } : { state: BranchState.Unknown, behind }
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
    forge: ForgeId.Gl,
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
    ...gitlabHead(mr, detail),
  }
}

const CHECK_FIELDS = `__typename
    ... on CheckRun { databaseId name status conclusion }
    ... on StatusContext { context state createdAt }`
const PAGE_INFO = 'pageInfo { hasNextPage endCursor }'

const PR_FRAGMENT = `fragment pr on PullRequest {
  id number title url isDraft state createdAt updatedAt headRefName baseRefName headRefOid
  baseRef { target { oid } }
  comments { totalCount }
  reviews { totalCount }
  author { __typename login }
  repository { nameWithOwner }
  mergeable mergeStateStatus reviewDecision
  reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } ... on Team { slug } } } }
  latestOpinionatedReviews(first: 20) { nodes { state author { login } } }
  reviewThreads(first: 100) { ${PAGE_INFO} nodes { isResolved } }
  commits(last: 1) { nodes { commit { id statusCheckRollup { state contexts(first: 100) { ${PAGE_INFO} nodes {
    ${CHECK_FIELDS}
  } } } } } }
}`

const GITHUB_QUERY = `query($mine: String!, $review: String!, $reviewed: String!, $assigned: String!) {
  viewer { login }
  mine: search(query: $mine, type: ISSUE, first: 50) { ${PAGE_INFO} nodes { ...pr } }
  review: search(query: $review, type: ISSUE, first: 50) { ${PAGE_INFO} nodes { ...pr } }
  reviewed: search(query: $reviewed, type: ISSUE, first: 50) { ${PAGE_INFO} nodes { ...pr } }
  assigned: search(query: $assigned, type: ISSUE, first: 50) { ${PAGE_INFO} nodes { ...pr } }
}
${PR_FRAGMENT}`

const SEARCH_PAGE = `query($q: String!, $after: String!) {
  search(query: $q, type: ISSUE, first: 50, after: $after) { ${PAGE_INFO} nodes { ...pr } }
}
${PR_FRAGMENT}`

const WATCHED_SEARCH = `query($q: String!) {
  search(query: $q, type: ISSUE, first: 50) { ${PAGE_INFO} nodes { ...pr } }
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

export const GITHUB_PAGES = { search: 4, threads: 5, checks: 5 }
const GITLAB_PAGES = { mrs: 1, discussions: 5, jobs: 5 }
const PER = 100
const WATCHED_DAYS = 30
const GITLAB_REUSE_MS = 5 * 60_000
const GL_MOVING = new Set(['running', 'pending', 'created', 'preparing', 'waiting_for_resource', 'waiting_for_callback', 'scheduled', 'canceling'])

const SEARCHES = {
  mine: 'is:pr is:open archived:false author:@me',
  review: 'is:pr is:open archived:false review-requested:@me',
  reviewed: 'is:pr is:open archived:false reviewed-by:@me -author:@me',
  assigned: 'is:pr is:open archived:false assignee:@me -author:@me',
}

const losesPrs = (answer: JsonRecord): boolean => {
  const data = rec(answer.data)
  return list(answer.errors).some(e => !list(rec(e).path).length) || Object.keys(SEARCHES).some(k => !isRecord(data[k]) || list(rec(data[k]).nodes).some(n => !isRecord(n)))
}

const graphqlArgs = (host: string, query: string, vars: Record<string, string>): string[] => [
  'api',
  'graphql',
  '--hostname',
  host,
  '-H',
  'Accept: application/vnd.github.merge-info-preview+json',
  '-f',
  `query=${query}`,
  ...Object.entries(vars).flatMap(([k, v]) => ['-f', `${k}=${v}`]),
]

export const githubArgs = (host: string): string[] => graphqlArgs(host, GITHUB_QUERY, SEARCHES)

const gitlabArgs = (host: string, path: string): string[] => ['api', '--hostname', host, path]

export type ForgeClientOptions = {
  run: Runner
  log: Pick<Logger, 'debug' | 'info' | 'warn'>
  timeoutMs?: number
  now?: () => number
}

type Read = { me: string; prs: Pr[]; isPartial?: true }

export function forgeClient({ run, log, timeoutMs = 30000, now = Date.now }: ForgeClientOptions): ForgeClient {
  const json = jsonCall(run, timeoutMs)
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

  async function partly(host: string, what: string, id: string, pages: () => Promise<void>): Promise<boolean> {
    try {
      await pages()
      return true
    } catch (err) {
      const { why, err: message, fields } = failure(err)
      log.warn('pages not fetched', { forge: 'gh', host, what, ...(id ? { id } : {}), why, err: message, ...fields })
      return false
    }
  }

  async function githubMore(host: string, data: JsonRecord): Promise<{ isWhole: boolean; lost: string[] }> {
    let isWhole = true
    const lost = Object.keys(SEARCHES).filter(k => !isRecord(data[k]))
    for (const [key, q] of Object.entries(SEARCHES)) {
      const isRead = await partly(host, key, '', () =>
        graphqlPages(data[key], async after => (await gql(host, SEARCH_PAGE, { q, after })).search, GITHUB_PAGES.search, pages => {
          cut(host, key)(pages)
          isWhole = false
        }))
      if (!isRead) lost.push(key)
    }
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
    return { isWhole: isWhole && !lost.length, lost }
  }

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

  async function github(host: string, before?: HostResult, watching?: Watching): Promise<Read> {
    const cmd = [CLI.gh, ...githubArgs(host)]
    const answer = await partial(cmd)
    const data = rec(rec(answer).data)
    if (!isRecord(data.viewer)) throw new ApiError('not a GraphQL answer', Why.Failed, cmd, 0)
    const more = await githubMore(host, data)
    let isWhole = more.isWhole && !losesPrs(rec(answer))
    const parsed = parseGithub(answer, host)
    if (!parsed) throw new ApiError('not a GraphQL answer', Why.Failed, cmd, 0)
    const listed = withLost(parsed.prs, before, { mine: more.lost.includes('mine'), asked: more.lost.includes('review'), review: more.lost.some(k => k === 'reviewed' || k === 'assigned') })
    const found: (Pr | null)[] = []
    const unread: string[] = []
    for (const q of watchedSearches(othersThan(watching?.authors ?? [], parsed.me), watching?.repos ?? [], watching?.isAnyone)) {
      const isRead = await partly(host, 'watched', '', async () => {
        found.push(...githubWatched(await gql(host, WATCHED_SEARCH, { q }), host))
      })
      if (!isRead) unread.push(q)
    }
    if (unread.length) isWhole = false
    found.push(...(before?.prs ?? []).filter(p => p.watched && unread.some(q => covers(q, p))).map(p => ({ ...p, mark: '', sha: '' })))
    return { me: parsed.me, prs: withWatched(listed, found), ...(isWhole ? {} : { isPartial: true as const }) }
  }

  async function gitlab(host: string, before?: HostResult, watching?: Watching): Promise<Read> {
    const api = (path: string) => [CLI.gl, ...gitlabArgs(host, path)]
    const cutGl = (what: string, id = '') => (pages: number) => log.debug('pages truncated', { forge: 'gl', host, what, pages, ...(id ? { id } : {}) })
    const pages = (path: string, most: number, what: string, id = '') =>
      restPages(async page => listOf(await json(api(withPage(path, PER, page))), what), PER, most, cutGl(what, id))
    let isWhole = true
    let isAssignedLost = false
    const lists = async (path: string, what: string): Promise<unknown[]> => {
      const most = GITLAB_PAGES.mrs * PER
      const items = await pages(path, GITLAB_PAGES.mrs, what)
      if (items.length >= most && list(await json(api(withPage(path, 1, most + 1)))).length) isWhole = false
      return items
    }
    const assignedTo = async (): Promise<unknown[]> => {
      try {
        return await lists(`merge_requests?scope=assigned_to_me&state=opened${me ? `&${encodeURIComponent('not[author_username]')}=${encodeURIComponent(me)}` : ''}`, 'assigned')
      } catch (err) {
        const { why, err: message, fields } = failure(err)
        if (why !== Why.Failed) throw err
        log.warn('pages not fetched', { forge: 'gl', host, what: 'assigned', why, err: message, ...fields })
        isWhole = false
        isAssignedLost = true
        return []
      }
    }
    const me = str(rec(await json(api('user'))).username)
    const mine = await lists('merge_requests?scope=created_by_me&state=opened', 'mine')
    const asked = me ? await lists(`merge_requests?scope=all&state=opened&reviewer_username=${encodeURIComponent(me)}`, 'review') : []
    const assigned = (await assignedTo()).filter(item => str(rec(rec(item).author).username) !== me)
    const others = watching?.isAnyone ? [''] : othersThan(watching?.authors ?? [], me)
    const watched: unknown[] = []
    const unread: { project: string; author: string }[] = []
    for (const project of others.length ? (watching?.repos ?? []) : [])
      for (const author of others)
        try {
          watched.push(...(await pages(`projects/${encodeURIComponent(project)}/merge_requests?state=opened${author ? `&author_username=${encodeURIComponent(author)}` : `&created_after=${encodeURIComponent(new Date(Date.now() - WATCHED_DAYS * 24 * 3600_000).toISOString())}`}`, GITLAB_PAGES.mrs, 'watched', project)))
        } catch (err) {
          const { why, err: message, fields } = failure(err)
          log.warn('pages not fetched', { forge: 'gl', host, what: 'watched', id: project, why, err: message, ...fields })
          if (!isMissing(err)) unread.push({ project, author })
        }
    const flags = new Map<string, { item: unknown; mine: boolean; asked: boolean; assigned: boolean; watched: boolean }>()
    for (const [items, flag] of [
      [mine, 'mine'],
      [asked, 'asked'],
      [assigned, 'assigned'],
      [watched, 'watched'],
    ] as const)
      for (const item of items) {
        const key = `${num(rec(item).project_id)}!${num(rec(item).iid)}`
        const had = flags.get(key) ?? { item, mine: false, asked: false, assigned: false, watched: false }
        had[flag] = true
        flags.set(key, had)
      }
    const prev = new Map((before?.prs ?? []).map(p => [p.url, p]))
    const prs = await pool([...flags.values()], 4, async ({ item, mine, asked, assigned, watched: other }): Promise<Pr | null> => {
      const review = asked || assigned
      const seen = other && !mine && !review ? { watched: true as const } : {}
      const it = rec(item)
      const base = `projects/${num(it.project_id)}/merge_requests/${num(it.iid)}`
      const url = str(it.web_url)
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
      const green = !pipeline.id || status === 'success'
      const sameJobs = had?.gitlab?.pipeline === pipelineKey && !GL_MOVING.has(status)
      const jobsPath = `projects/${num(it.project_id)}/pipelines/${num(pipeline.id)}/jobs`
      const jobs = green || sameJobs ? null : await maybeAll(() => pages(jobsPath, GITLAB_PAGES.jobs, 'jobs', url))
      const pr = gitlabPr(item, { mr, approvals, discussions, jobs }, host)
      if (!pr) return null
      const fresh = {
        ...pr.reviews,
        ...(approvals === null && had ? { approvedBy: had.reviews.approvedBy, required: had.reviews.required, waiting: had.reviews.waiting } : {}),
        ...(discussions === null && had ? { threads: had.reviews.threads } : {}),
      }
      const { approvedBy, required, waiting, threads } = reuse?.reviews ?? fresh
      const reviews = { ...pr.reviews, approvedBy, required, waiting, threads, reviewers: [...new Set([...pr.reviews.reviewers, ...approvedBy])] }
      const partsRead = mr !== null && (reuse !== null || (approvals !== null && discussions !== null))
      const jobsRead = mr !== null && (green || sameJobs || jobs !== null)
      const gitlab = {
        stamp: partsRead ? stamp : '',
        at: reuse?.gitlab?.at ?? now(),
        pipeline: jobsRead ? pipelineKey : '',
      }
      if (mr === null) return { ...pr, ...(had ? { pipeline: had.pipeline, branch: had.branch, ...(had.sha === pr.sha ? { headPipeline: had.headPipeline } : {}) } : {}), reviews, mine, review, asked, ...seen, gitlab, mark: '' }
      const shown = sameJobs && !green && had ? had.pipeline : pr.pipeline
      const detail = rec(mr)
      const mark = markOf([stamp, detail.detailed_merge_status, detail.has_conflicts, detail.diverged_commits_count, pipelineKey, shown, [...approvedBy].sort(), threads])
      return { ...pr, pipeline: shown, reviews, mine, review, asked, ...seen, gitlab, mark }
    })
    const kept = (before?.prs ?? []).filter(p => p.watched && unread.some(u => u.project.toLowerCase() === p.repo.toLowerCase() && (!u.author || sameLogin(u.author, p.author)))).map(p => ({ ...p, mark: '', sha: '' }))
    const listed = withLost(prs.filter((p): p is Pr => p !== null), before, { review: isAssignedLost })
    return { me, prs: withWatched(listed, kept), ...(isWhole && !unread.length ? {} : { isPartial: true as const }) }
  }

  async function resetAt(forge: ForgeId, host: string): Promise<number> {
    const fallback = now() + LIMITED_MS
    if (forge !== ForgeId.Gh) return fallback
    try {
      const r = rec(rec(await json([CLI.gh, 'api', '--hostname', host, 'rate_limit'])).resources)
      const spent = ['graphql', 'core', 'search'].map(k => rec(r[k])).filter(b => Number(b.remaining) === 0 && Number(b.reset) > 0)
      const reset = Math.max(0, ...spent.map(b => Number(b.reset) * 1000))
      return reset > now() ? Math.min(reset + 5_000, now() + 60 * 60_000) : fallback
    } catch (err) {
      log.debug('rate limit not read', { forge, id: host, err: errorMessage(err) })
      return fallback
    }
  }

  return {
    async fetch(forge, host, before, watching) {
      const started = now()
      log.debug('prs fetch started', { forge, host })
      try {
        const { me, prs, isPartial } = forge === ForgeId.Gh ? await github(host, before, watching) : await gitlab(host, before, watching)
        const ms = now() - started
        log.debug('prs fetched', { forge, host, ms, prs: prs.length, mine: prs.filter(p => p.mine).length, review: prs.filter(p => p.review).length, watched: prs.filter(p => p.watched).length })
        return { forge, host, me, at: now(), ms, prs, ...(isPartial ? { isPartial } : {}), ok: true }
      } catch (err) {
        const ms = now() - started
        const { why, err: message, fields } = failure(err)
        log.warn('prs not fetched', { forge, host, ms, why, err: message, ...fields })
        const prs = keepsData(why) ? (before?.prs ?? []) : []
        const until = why === Why.Limited ? await resetAt(forge, host) : undefined
        if (until) log.info('host rate-limited', { forge, id: host, until: new Date(until).toISOString() })
        return { forge, host, me: before?.me ?? '', at: before?.at ?? 0, ms, prs, ok: false, why, err: message, ...(until ? { until } : {}) }
      }
    },
  }
}
