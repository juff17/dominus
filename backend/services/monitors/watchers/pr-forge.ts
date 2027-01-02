import { ForgeKind, parsePrUrl, quote } from '../../../core/forge.ts'
import { logger } from '../../../core/log.ts'
import { pipelineKey } from './babysit.ts'
import { type Forge, type Job, type Make, GitHub, GitLab, JobState, ageMinutes, forgeFor } from './forge.ts'
import type { MergeRun } from './pr-after.ts'
import { withoutReplaced } from '../../../clients/forge/checks.ts'
import { ShapeError, filled, items, need, opt, parseJson, show, textIn } from '../../../agents/watching/reply.ts'

export const LOG = logger('watch_pr')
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
  runIds: string[] = []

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
    const every = (await this.pages(`${this.repo()}/commits/${show(sha)}/check-runs`, 'check_runs')).map(c => this.check(c))
    const checks = withoutReplaced(every, c => c.status === JobState.Canceled)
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
    this.runIds = runs.map(r => show(need(r, 'id')))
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
    return { checks, runs_open: this.runsOpen, url: '', pipelines: this.runIds.map(id => pipelineKey(this, id)) }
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
    const id = need(latest, 'id')
    return { checks: await this.pipelineJobs(id), runs_open: false, url: show(need(latest, 'web_url')), pipelines: [pipelineKey(this, id)] }
  }
}

const makeForge: Make = (kind, host, project) => (kind === ForgeKind.Github ? new PrGitHub(host, project, LOG) : new PrGitLab(host, project, LOG))

export function prUrl(url: string): [PrGitHub | PrGitLab, number] | null {
  const p = parsePrUrl(url)
  return p ? [forgeFor(makeForge, p.repo) as PrGitHub | PrGitLab, p.number] : null
}
