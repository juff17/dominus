// GitHub and GitLab through gh and glab, for the watchers (dominus-watch-pr,
// dominus-watch-pipeline). Its failure words are what [auth], [setup] and
// [error] lines quote, and each poll makes as few API calls as it can.
//
// Every call is `gh api` / `glab api --hostname <host>`, authenticated by the
// CLI's own login or a token in the environment, which both prefer. No token
// is read here, and nothing here runs, retries, cancels or approves a job.
//
// services/monitors has its own forge reads for the Monitors view. Those
// answer with first-line errors and a Why, which would change the lines the
// watchers print. The job states are shared: githubJobState and
// gitlabJobState, and tests/contract/pipeline-states.test.mjs holds the
// watchers' stage rollup to Alt+M's.

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

import { onPath } from '../../core/forge.ts'
import type { Logger } from '../../core/log.ts'
import { githubJobState, gitlabJobState } from '../monitors/pipelines.ts'
import { PyError, type When, asStr, fromIso, get, head, isDict, item, iter, join, len, nowUs, or, osError, pyLoads, pyRepr, pyStr, pyStrip, quote, splitlines, truthy, typeError, typeName, valueError } from './py.ts'

// The host refused the token, or there was none.
export class AuthError extends PyError {
  constructor(message: string) {
    super('AuthError', message)
  }
}
// Any other failed call. Worth retrying.
export class ApiError extends PyError {
  constructor(message: string) {
    super('ApiError', message)
  }
}
// subprocess.TimeoutExpired's words for a call that ran out of time.
export class TimeoutExpired extends PyError {
  constructor(cmd: readonly string[], seconds: number) {
    super('TimeoutExpired', `Command '${pyRepr([...cmd])}' timed out after ${seconds} seconds`)
  }
}

// A token that was refused, or none at all: gh and glab then ask you to log in.
const REFUSED = /HTTP 401\b|Bad credentials|Unauthorized|(gh|glab) auth login|(GH|GITHUB|GITLAB)_TOKEN environment variable/i

export type Ran = { code: number | null; out: string; err: string; timedOut: boolean }

// A program's output, waited for. A program that isn't there is an OSError
// in Python's words, and one past `timeoutS` is killed.
export function exec(cmd: readonly string[], { cwd, timeoutS }: { cwd?: string; timeoutS: number }): Promise<Ran> {
  return new Promise((resolve, reject) => {
    // A missing cwd is named as the missing file.
    if (cwd !== undefined && !existsSync(cwd)) return reject(osError('ENOENT', cwd))
    const child = spawn(cmd[0] ?? '', cmd.slice(1), { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutS * 1000)
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.stderr.on('data', (d: Buffer) => err.push(d))
    child.on('error', e => {
      clearTimeout(timer)
      const code = (e as NodeJS.ErrnoException).code
      reject(code === 'ENOENT' || code === 'EACCES' ? osError(code, cmd[0]) : e)
    })
    child.on('close', code => {
      clearTimeout(timer)
      resolve({ code, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(err).toString('utf8'), timedOut })
    })
  })
}

// How long a gh or glab call may take.
export const CALL_S = 90

// stdout of cmd, or an AuthError / ApiError carrying stderr's last line. The
// failure is logged whole to `log`, the calling watcher's.
export async function run(cmd: readonly string[], log: Logger, cwd?: string): Promise<string> {
  const started = performance.now()
  const r = await exec(cmd, { cwd, timeoutS: CALL_S })
  if (r.timedOut) throw new TimeoutExpired(cmd, CALL_S)
  const ms = Math.round(performance.now() - started)
  if (r.code !== 0) {
    const err = pyStrip(r.err || r.out)
    const lines = splitlines(err)
    const last = err ? (lines[lines.length - 1] ?? '') : `exit ${r.code}`
    // The whole stderr, which an event line cuts to its last line.
    log.warn('command failed', { cmd, exit: r.code, ms, err: err.slice(-4000) })
    if (REFUSED.test(err)) throw new AuthError(last)
    throw new ApiError(last)
  }
  if (log.enabled('debug')) log.debug('command ran', { cmd, ms })
  return r.out
}

// ------------------------------------------------------------ addresses

const DEFAULT_PORTS: Record<string, number> = { https: 443, http: 80 }

// urlparse's host name and port, read as Python reads a netloc.
function netloc(text: string): { hostname: string | null; port: number | null } {
  const hostinfo = text.slice(text.lastIndexOf('@') + 1)
  let host = hostinfo
  let port = ''
  const v6 = /^\[([^\]]*)\](?::(.*))?$/.exec(hostinfo)
  if (v6) {
    host = v6[1]
    port = v6[2] ?? ''
  } else if (hostinfo.includes(':')) {
    host = hostinfo.slice(0, hostinfo.indexOf(':'))
    port = hostinfo.slice(hostinfo.indexOf(':') + 1)
  }
  let n: number | null = null
  if (port) {
    if (!/^\d+$/.test(port)) throw valueError(`Port could not be cast to integer value as ${pyRepr(port)}`)
    n = Number(port)
    if (n > 65535) throw valueError('Port out of range 0-65535')
  }
  return { hostname: host ? host.toLowerCase() : null, port: n }
}

// [host, path] of a web URL, or null. The host keeps a port the URL names, as
// gh and glab need it in --hostname. The scheme's own is dropped.
export function splitUrl(url: string): [string, string] | null {
  const s = pyStrip(url).replace(/[\t\r\n]/g, '')
  const scheme = /^([A-Za-z][A-Za-z0-9+\-.]*):/.exec(s)
  let rest = scheme ? s.slice(scheme[0].length) : s
  const proto = scheme ? scheme[1].toLowerCase() : ''
  let loc = ''
  if (rest.startsWith('//')) {
    const end = rest.slice(2).search(/[/?#]/)
    loc = end < 0 ? rest.slice(2) : rest.slice(2, 2 + end)
    rest = end < 0 ? '' : rest.slice(2 + end)
  }
  let path = rest.replace(/[?#].*$/s, '')
  // urlparse takes ;params off the last segment of an http(s) path.
  if (['', 'http', 'https'].includes(proto) && path.includes(';')) {
    const slash = path.lastIndexOf('/')
    const semi = path.indexOf(';', slash + 1)
    if (semi >= 0) path = path.slice(0, semi)
  }
  let parts: { hostname: string | null; port: number | null }
  try {
    parts = netloc(loc)
  } catch {
    return null
  }
  if (!parts.hostname) return null
  const host = parts.port === null || parts.port === DEFAULT_PORTS[proto] ? parts.hostname : `${parts.hostname}:${parts.port}`
  return [host, path.replace(/^\/+|\/+$/g, '')]
}

// [host, project] of a git remote, without its port.
export function parseRemote(url: string): [string, string] {
  const s = pyStrip(url)
  // Only a URL with a scheme has a port: in scp form (git@host:42/proj.git)
  // what follows the colon is the path.
  const m = /^\w+:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/.exec(s) ?? /^(?:[^@/]+@)?([^/:]+):(?!\/\/)(.+?)(?:\.git)?\/?$/.exec(s)
  return m ? [m[1], m[2]] : ['', '']
}

// Minutes since an API time.
export function ageMinutes(iso: unknown): number {
  if (!truthy(iso)) return 0
  const then = fromIso(iso)
  if (!then.aware) throw typeError("can't subtract offset-naive and offset-aware datetimes")
  return (nowUs() - then.us) / 60_000_000
}

// ------------------------------------------------------------ jobs

// One job of either host, in the shape stages() and the reports read. A
// workflow run waiting for approval has no group, job, started or finished.
export type Job = {
  id: unknown
  name: unknown
  group?: unknown
  job?: unknown
  status: string
  url: unknown
  waited: number
  started?: unknown
  finished?: unknown
  allow_failure: unknown
  run?: string
}
export type Json = Record<string, unknown>

export type ForgeKind = 'github' | 'gitlab'

export abstract class Forge {
  readonly host: string
  readonly project: string
  readonly log: Logger
  abstract readonly cli: string
  abstract readonly kind: ForgeKind
  constructor(host: string, project: string, log: Logger) {
    this.host = host
    this.project = project
    this.log = log
  }

  async api(path: string): Promise<unknown> {
    const out = await run([this.cli, 'api', '--hostname', this.host, path], this.log)
    return pyStrip(out) ? pyLoads(out) : null
  }

  async pages(path: string, key?: string): Promise<unknown[]> {
    const items: unknown[] = []
    const sep = path.includes('?') ? '&' : '?'
    for (let page = 1; ; page++) {
      const data = await this.api(`${path}${sep}per_page=100&page=${page}`)
      const batch = key ? item(data, key) : data
      items.push(...iter(batch))
      if (len(batch) < 100) return items
    }
  }

  // Why calls can't be made from here (the CLI missing), as a line for the
  // user, or null. A missing login shows on the first call, as an AuthError.
  problem(): string | null {
    return onPath(this.cli) ? null : `${this.cli} is not installed. Install it, then start the watcher again.`
  }

  // What to tell the user when the host refused the CLI's login.
  loginHint(): string {
    const where = this.host ? ` to ${this.host}` : ''
    const login = `${this.cli} auth login${this.host ? ` --hostname ${this.host}` : ''}`
    return `${this.cli} isn't logged in${where}, or its token lacks a permission this needs. Run \`${login}\` in a terminal (the README's Tokens section lists the permissions), then try again`
  }

  abstract me(): Promise<string>
}

// str.partition(' / ').
function partition(v: unknown, sep: string): [string, string] {
  const s = asStr(v, 'partition')
  const at = s.indexOf(sep)
  return at < 0 ? [s, ''] : [s.slice(0, at), s.slice(at + sep.length)]
}

export class GitHub extends Forge {
  readonly cli = 'gh'
  readonly kind = 'github'

  repo(): string {
    return `repos/${this.project}`
  }

  async me(): Promise<string> {
    return item(await this.api('user'), 'login') as string
  }

  // A check run's or an Actions job's status and conclusion, as one of the
  // shared job states.
  static checkStatus(c: unknown): string {
    const status = item(c, 'status')
    const conclusion = get(c, 'conclusion')
    return githubJobState(typeof status === 'string' ? status : '', typeof conclusion === 'string' ? conclusion : '')
  }

  // A check run or an Actions job in the shared job shape.
  check(c: unknown): Job {
    const [group, job] = partition(item(c, 'name'), ' / ')
    const id = item(c, 'id')
    const name = item(c, 'name')
    const status = GitHub.checkStatus(c)
    const url = or(or(get(c, 'html_url'), get(c, 'details_url')), '')
    const waited = item(c, 'status') === 'queued' ? ageMinutes(get(c, 'started_at')) : 0
    return { id, name, group, job: job || group, status, url, waited, started: get(c, 'started_at'), finished: get(c, 'completed_at'), allow_failure: false }
  }

  workflowRun(runId: unknown): Promise<unknown> {
    return this.api(`${this.repo()}/actions/runs/${pyStr(runId)}`)
  }

  // A run of this repo's own commits: a fork's pull_request run from a
  // branch of the same name matches a branch filter too.
  ownRun(r: unknown): boolean {
    const headRepo = or(get(r, 'head_repository'), {})
    const repo = or(get(r, 'repository'), {})
    if (get(headRepo, 'id') !== null && get(repo, 'id') !== null) return item(headRepo, 'id') === item(repo, 'id')
    return asStr(or(get(headRepo, 'full_name'), this.project), 'lower').toLowerCase() === this.project.toLowerCase()
  }

  async latestRun(ref: string): Promise<unknown> {
    const filt = /^[0-9a-f]{40}$/.test(ref) ? `head_sha=${ref}` : `branch=${quote(ref, '')}`
    // A busy repo's newest runs on main can all be forks': a few pages on.
    for (let page = 1; page < 6; page++) {
      const more = page > 1 ? `&page=${page}` : ''
      const runs = iter(or(get(await this.api(`${this.repo()}/actions/runs?${filt}&per_page=20${more}`), 'workflow_runs'), []))
      const own = runs.filter(r => this.ownRun(r))
      if (own.length) return own[0]
      if (runs.length < 20) break
    }
    return null
  }

  async runJobs(runId: unknown): Promise<Job[]> {
    return (await this.pages(`${this.repo()}/actions/runs/${pyStr(runId)}/jobs?filter=latest`, 'jobs')).map(j => this.check(j))
  }
}

// A merged-results pipeline's or a merge train's ref: it tests a merge commit
// made for the MR, not the MR's head itself.
const MERGE_REF = /^refs\/merge-requests\/(\d+)\/(?:merge|train)$/

export class GitLab extends Forge {
  readonly cli = 'glab'
  readonly kind = 'gitlab'
  private readonly mergeParents = new Map<string, unknown[]>()

  proj(): string {
    return `projects/${quote(this.project, '')}`
  }

  // Whether a pipeline on `ref` at `sha` tests MR `iid`'s head commit: its
  // own sha, or a merge commit with the head among its parents.
  async testsHead(iid: number, ref: unknown, sha: unknown, headSha: unknown): Promise<boolean> {
    if (sha === headSha) return true
    const m = MERGE_REF.exec(asStr(or(ref, ''), 'fullmatch'))
    if (!m || m[1] !== String(iid) || !truthy(sha) || !truthy(headSha)) return false
    const key = pyStr(sha)
    if (!this.mergeParents.has(key)) this.mergeParents.set(key, iter(or(get(or(await this.api(`${this.proj()}/repository/commits/${key}`), {}), 'parent_ids'), [])))
    return (this.mergeParents.get(key) ?? []).includes(headSha)
  }

  async me(): Promise<string> {
    return item(await this.api('user'), 'username') as string
  }

  // created, scheduled, waiting_for_resource and the like wait on other jobs,
  // not on a runner, so they never count as stuck.
  job(j: unknown, url: unknown): Job {
    const raw = item(j, 'status')
    const status = gitlabJobState(typeof raw === 'string' ? raw : '')
    const queued = status === 'pending' ? get(j, 'queued_duration') : null
    const id = item(j, 'id')
    const name = `${pyStr(item(j, 'name'))} (stage ${pyStr(item(j, 'stage'))})`
    const waitedBy = or(queued, 0)
    if (typeof waitedBy !== 'number') throw typeError(`unsupported operand type(s) for /: '${typeName(waitedBy)}' and 'int'`)
    return {
      id,
      name,
      group: item(j, 'stage'),
      job: item(j, 'name'),
      status,
      url,
      waited: waitedBy / 60,
      started: get(j, 'started_at'),
      finished: get(j, 'finished_at'),
      allow_failure: get(j, 'allow_failure', false),
    }
  }

  pipeline(pipelineId: unknown): Promise<unknown> {
    return this.api(`${this.proj()}/pipelines/${pyStr(pipelineId)}`)
  }

  async latestPipeline(ref: string): Promise<unknown> {
    const found = or(await this.api(`${this.proj()}/pipelines?ref=${quote(ref, '')}&order_by=id&sort=desc&per_page=1`), [])
    return truthy(found) ? item(found, 0) : null
  }

  async pipelineJobs(pipelineId: unknown): Promise<Job[]> {
    const base = `${this.proj()}/pipelines/${pyStr(pipelineId)}`
    const jobs = (await this.pages(`${base}/jobs`)).map(j => this.job(j, item(j, 'web_url')))
    // Child pipelines appear as bridge jobs. Their own jobs are not listed.
    for (const b of await this.pages(`${base}/bridges`)) {
      const down = or(get(b, 'downstream_pipeline'), {})
      jobs.push(this.job(b, truthy(get(down, 'web_url')) ? get(down, 'web_url') : item(b, 'web_url')))
    }
    return jobs
  }
}

// GitHub or GitLab from a host name alone, or null when the name doesn't say.
export function forHost(host: string): ForgeKind | null {
  const name = host.split(':')[0].toLowerCase()
  const first = name.split('.')[0]
  if (name === 'github.com' || first.includes('github')) return 'github'
  if (name === 'gitlab.com' || first.includes('gitlab')) return 'gitlab'
  return null
}

export type Make = (kind: ForgeKind, host: string, project: string) => Forge

// [forge, number] of a PR or MR link, or null for any other link.
export function parsePrUrl(url: string, make: Make): [Forge, number] | null {
  const [host, path] = splitUrl(url) ?? ['', '']
  const gh = /^(.+?)\/pull\/(\d+)/.exec(path)
  if (gh) return [make('github', host, gh[1]), Number(gh[2])]
  const gl = /^(.+?)\/-\/merge_requests\/(\d+)/.exec(path)
  if (gl) return [make('gitlab', host, gl[1]), Number(gl[2])]
  return null
}

// ------------------------------------------------------------ stages

export const UNFINISHED: ReadonlySet<string> = new Set(['waiting', 'pending', 'running', 'manual'])
const MARK: Record<string, string> = { passed: '✓', failed: '✗', canceled: '⊘', running: '⏳', manual: '⏸', waiting: '' }

export type Stage = { name: unknown; status: string; done: boolean; started: boolean; jobs: unknown[] }

// Jobs grouped into stages, in pipeline order (by first job id).
export function stages(checks: readonly Job[]): Stage[] {
  const groups = new Map<unknown, Job[]>()
  for (const c of checks) {
    if (!truthy(c.group)) continue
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
    const required = jobs.filter(j => !truthy(j.allow_failure))
    const counted = required.length ? required : jobs
    const seen = new Set(counted.map(j => j.status))
    if ([...seen].every(s => s === 'skipped')) continue
    const has = (...s: string[]) => s.some(x => seen.has(x))
    const status = has('failed') ? 'failed' : has('running', 'pending') ? 'running' : has('manual') ? 'manual' : has('waiting') ? 'waiting' : has('canceled') ? 'canceled' : 'passed'
    out.push({
      name,
      status,
      done: ![...seen].some(s => UNFINISHED.has(s)),
      // GitHub sets started_at on a job still queued for a runner or waiting
      // on an approval: that's not started.
      started: counted.some(j => ['running', 'success', 'failed', 'canceled'].includes(j.status) || (truthy(j.started) && !['pending', 'manual', 'waiting'].includes(j.status))),
      jobs: jobs.filter(j => j.status !== 'skipped').map(j => j.job),
    })
  }
  return out
}

// Every stage in order with its mark, e.g. "CI ✓ · QA ⏳ · EU". The stage
// named `detail` also lists its jobs.
export function progress(groups: readonly Stage[], detail?: unknown): string {
  return groups
    .map(g => {
      let text = pyStrip(`${pyStr(g.name)} ${MARK[g.status] ?? ''}`)
      const alone = g.jobs.length === 1 && g.jobs[0] === g.name
      if (detail !== undefined && g.name === detail && !alone) text += ` (${join(', ', g.jobs)})`
      return text
    })
    .join(' · ')
}

// " in 12m" or " in 1h 4m" from the first start to the last finish.
export function duration(checks: readonly Pick<Job, 'started' | 'finished'>[]): string {
  const starts: When[] = checks.filter(c => truthy(c.started)).map(c => fromIso(c.started))
  const ends: When[] = checks.filter(c => truthy(c.finished)).map(c => fromIso(c.finished))
  if (!starts.length || !ends.length) return ''
  const mins = Math.floor((Math.max(...ends.map(e => e.us)) - Math.min(...starts.map(s => s.us))) / 60_000_000)
  return mins >= 60 ? ` in ${Math.floor(mins / 60)}h ${mins % 60}m` : ` in ${Math.max(mins, 1)}m`
}

// head() for the watchers that cut a sha to its first characters.
export const short = (sha: unknown, n = 8): string => head(sha, n)
export { isDict }
