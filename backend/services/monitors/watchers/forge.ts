import { type Call, type ForgeKind, type Repo, api, cliCall, commitParents, onPath, pages, projectPath, quote, testsHead } from '../../../core/forge.ts'
import type { Logger } from '../../../core/log.ts'
import { run as runProgram } from '../../../core/proc.ts'
import { JobState, githubJobState, gitlabJobState } from '../../../clients/forge/pipelines.ts'

export { JobState }
import { apiTime, filled, items, need, opt, show } from '../../../agents/watching/reply.ts'

const CALL_S = 90

export const callFor = (log: Logger): Call =>
  cliCall((args, o) => runProgram(args, { timeout: o.timeoutMs, maxBuffer: 64 * 1024 * 1024, ...(o.cwd ? { cwd: o.cwd } : {}) }), log, () => CALL_S * 1000)

export function ageMinutes(iso: unknown): number {
  if (!filled(iso)) return 0
  return (Date.now() - apiTime(iso)) / 60_000
}

export type Job = {
  id: unknown
  name: string
  group?: string
  job?: string
  status: string
  url: string
  waited: number
  started?: unknown
  finished?: unknown
  allow_failure: boolean
  run?: string
}

export abstract class Forge implements Repo {
  readonly host: string
  readonly project: string
  readonly log: Logger
  readonly call: Call
  abstract readonly cli: 'gh' | 'glab'
  abstract readonly kind: ForgeKind
  constructor(host: string, project: string, log: Logger, call: Call = callFor(log)) {
    this.host = host
    this.project = project
    this.log = log
    this.call = call
  }

  api(path: string): Promise<unknown> {
    return api(this.call, this, path)
  }

  pages(path: string, key?: string): Promise<unknown[]> {
    return pages(this.call, this, path, key)
  }

  problem(): string | null {
    return onPath(this.cli) ? null : `${this.cli} is not installed. Install it, then start the watcher again.`
  }

  abstract me(): Promise<string>
}

export class GitHub extends Forge {
  readonly cli = 'gh'
  readonly kind = 'github'

  repo(): string {
    return `repos/${this.project}`
  }

  async me(): Promise<string> {
    return show(need(await this.api('user'), 'login'))
  }

  static checkStatus(c: unknown): string {
    const status = need(c, 'status')
    const conclusion = opt(c, 'conclusion')
    return githubJobState(typeof status === 'string' ? status : '', typeof conclusion === 'string' ? conclusion : '')
  }

  check(c: unknown): Job {
    const name = show(need(c, 'name'))
    const at = name.indexOf(' / ')
    const [group, job] = at < 0 ? [name, ''] : [name.slice(0, at), name.slice(at + 3)]
    return {
      id: need(c, 'id'),
      name,
      group,
      job: job || group,
      status: GitHub.checkStatus(c),
      url: show(opt(c, 'html_url') || opt(c, 'details_url')),
      waited: need(c, 'status') === 'queued' ? ageMinutes(opt(c, 'started_at')) : 0,
      started: opt(c, 'started_at'),
      finished: opt(c, 'completed_at'),
      allow_failure: false,
    }
  }

  workflowRun(runId: unknown): Promise<unknown> {
    return this.api(`${this.repo()}/actions/runs/${show(runId)}`)
  }

  ownRun(r: unknown): boolean {
    const headRepo = opt(r, 'head_repository', {})
    const repo = opt(r, 'repository', {})
    const headId = opt(headRepo, 'id')
    const id = opt(repo, 'id')
    if (headId !== null && id !== null) return headId === id
    return show(opt(headRepo, 'full_name') || this.project).toLowerCase() === this.project.toLowerCase()
  }

  async latestRun(ref: string): Promise<unknown> {
    const filt = /^[0-9a-f]{40}$/.test(ref) ? `head_sha=${ref}` : `branch=${quote(ref)}`
    for (let page = 1; page < 6; page++) {
      const more = page > 1 ? `&page=${page}` : ''
      const runs = items(opt(await this.api(`${this.repo()}/actions/runs?${filt}&per_page=20${more}`), 'workflow_runs', []), 'workflow_runs')
      const own = runs.filter(r => this.ownRun(r))
      if (own.length) return own[0]
      if (runs.length < 20) break
    }
    return null
  }

  async runJobs(runId: unknown): Promise<Job[]> {
    return (await this.pages(`${this.repo()}/actions/runs/${show(runId)}/jobs?filter=latest`, 'jobs')).map(j => this.check(j))
  }
}

export class GitLab extends Forge {
  readonly cli = 'glab'
  readonly kind = 'gitlab'
  private readonly mergeParents = new Map<string, unknown[]>()

  proj(): string {
    return projectPath(this)
  }

  testsHead(iid: number, ref: unknown, sha: unknown, headSha: unknown): Promise<boolean> {
    const parents = async (s: string): Promise<unknown[]> => {
      if (!this.mergeParents.has(s)) this.mergeParents.set(s, await commitParents(this.call, this, s))
      return this.mergeParents.get(s) ?? []
    }
    return testsHead(parents, iid, show(ref), show(sha), show(headSha))
  }

  async me(): Promise<string> {
    return show(need(await this.api('user'), 'username'))
  }

  job(j: unknown, url: unknown): Job {
    const raw = need(j, 'status')
    const status = gitlabJobState(typeof raw === 'string' ? raw : '')
    const queued = status === JobState.Pending ? opt(j, 'queued_duration') : null
    return {
      id: need(j, 'id'),
      name: `${show(need(j, 'name'))} (stage ${show(need(j, 'stage'))})`,
      group: show(need(j, 'stage')),
      job: show(need(j, 'name')),
      status,
      url: show(url),
      waited: (typeof queued === 'number' ? queued : 0) / 60,
      started: opt(j, 'started_at'),
      finished: opt(j, 'finished_at'),
      allow_failure: opt(j, 'allow_failure') === true,
    }
  }

  pipeline(pipelineId: unknown): Promise<unknown> {
    return this.api(`${this.proj()}/pipelines/${show(pipelineId)}`)
  }

  async latestPipeline(ref: string): Promise<unknown> {
    const found = (await this.api(`${this.proj()}/pipelines?ref=${quote(ref)}&order_by=id&sort=desc&per_page=1`)) ?? []
    return items(found, 'pipelines')[0] ?? null
  }

  async pipelineJobs(pipelineId: unknown): Promise<Job[]> {
    const base = `${this.proj()}/pipelines/${show(pipelineId)}`
    const jobs = (await this.pages(`${base}/jobs`)).map(j => this.job(j, need(j, 'web_url')))
    for (const b of await this.pages(`${base}/bridges`)) {
      const down = opt(b, 'downstream_pipeline', {})
      jobs.push(this.job(b, opt(down, 'web_url') || need(b, 'web_url')))
    }
    return jobs
  }
}

export type Make = (kind: ForgeKind, host: string, project: string) => Forge

export const forgeFor = (make: Make, r: Repo): Forge => make(r.kind, r.host, r.project)

export const UNFINISHED: ReadonlySet<string> = new Set(['waiting', 'pending', 'running', 'manual'])
const MARK: Record<string, string> = { passed: '✓', failed: '✗', canceled: '⊘', running: '⏳', manual: '⏸', waiting: '' }

export type Stage = { name: string; status: string; done: boolean; started: boolean; jobs: string[] }

export function stages(checks: readonly Job[]): Stage[] {
  const groups = new Map<string, Job[]>()
  for (const c of checks) {
    if (!c.group) continue
    const list = groups.get(c.group) ?? []
    list.push(c)
    groups.set(c.group, list)
  }
  const firstId = (jobs: Job[]): number => {
    const ids = jobs.map(j => j.id).filter((id): id is number => typeof id === 'number' && Number.isInteger(id))
    return ids.length ? Math.min(...ids) : Number.POSITIVE_INFINITY
  }
  const out: Stage[] = []
  for (const [name, jobs] of [...groups].sort((a, b) => firstId(a[1]) - firstId(b[1]) || 0)) {
    const required = jobs.filter(j => !j.allow_failure)
    const counted = required.length ? required : jobs
    const seen = new Set(counted.map(j => j.status))
    if ([...seen].every(s => s === 'skipped')) continue
    const has = (...s: string[]) => s.some(x => seen.has(x))
    const status = has('failed') ? 'failed' : has('running', 'pending') ? 'running' : has('manual') ? 'manual' : has('waiting') ? 'waiting' : has('canceled') ? 'canceled' : 'passed'
    out.push({
      name,
      status,
      done: ![...seen].some(s => UNFINISHED.has(s)),
      started: counted.some(j => ['running', 'success', 'failed', 'canceled'].includes(j.status) || (filled(j.started) && !['pending', 'manual', 'waiting'].includes(j.status))),
      jobs: jobs.filter(j => j.status !== 'skipped').map(j => j.job ?? ''),
    })
  }
  return out
}

export function progress(groups: readonly Stage[], detail?: string): string {
  return groups
    .map(g => {
      let text = `${g.name} ${MARK[g.status] ?? ''}`.trim()
      const alone = g.jobs.length === 1 && g.jobs[0] === g.name
      if (detail !== undefined && g.name === detail && !alone) text += ` (${g.jobs.join(', ')})`
      return text
    })
    .join(' · ')
}

export function duration(checks: readonly Pick<Job, 'started' | 'finished'>[]): string {
  const starts = checks.filter(c => filled(c.started)).map(c => apiTime(c.started))
  const ends = checks.filter(c => filled(c.finished)).map(c => apiTime(c.finished))
  if (!starts.length || !ends.length) return ''
  const mins = Math.floor((Math.max(...ends) - Math.min(...starts)) / 60_000)
  return mins >= 60 ? ` in ${Math.floor(mins / 60)}h ${mins % 60}m` : ` in ${Math.max(mins, 1)}m`
}

export const short = (sha: unknown, n = 8): string => show(sha).slice(0, n)
