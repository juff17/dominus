// GitHub and GitLab through gh and glab: the one place that knows which CLI
// is which, whether one is installed and logged in, what a PR or MR link
// names, and how a call is made and fails. Monitors, Settings, the proposal
// kinds and the watchers all read the forges through this.
//
// No token is read here: gh and glab use their own login for the host.

import { type Fields, type Logger, errorMessage } from './log.ts'
import { inPath, isRunnable } from './paths.ts'
import type { RunResult, Runner } from './proc.ts'

export type ForgeId = 'gh' | 'gl'
export const CLI = { gh: 'gh', gl: 'glab' } as const satisfies Record<ForgeId, string>

// missing: CLI not installed; auth: not logged in; failed: anything else
// (a timeout, the network, an answer it couldn't read).
export type Why = 'missing' | 'auth' | 'failed'

// Whether cmd is an executable in one of PATH's folders.
export const onPath = (cmd: string, path = process.env.PATH): boolean => inPath(cmd, path).some(isRunnable)

// What gh and glab say when the host refused the login, or there is none.
const REFUSED = /HTTP 401\b|\b401\b|bad credentials|unauthori[sz]ed|(gh|glab) auth login|(GH|GITHUB|GITLAB)_TOKEN environment variable|not logged|logged in|authenticat|no token/i

export function whyFailed(r: Pick<RunResult, 'err' | 'exit' | 'code'>): Why {
  if (/ENOENT/.test(r.err) || r.code === 'ENOENT') return 'missing'
  if (REFUSED.test(r.err)) return 'auth'
  return 'failed'
}

// A gh or glab call that failed. The message is the last line it printed,
// where both CLIs put the reason; AuthError and ApiError tell a refused
// login from everything else.
export class CallFailed extends Error {
  readonly why: Why
  readonly cmd: string[]
  readonly exit: number | null
  // What it printed all the same: gh api graphql exits 1 on an answer with
  // errors, data and all.
  readonly out: string
  constructor(message: string, why: Why, cmd: string[], exit: number | null, out = '') {
    super(message)
    this.why = why
    this.cmd = cmd
    this.exit = exit
    this.out = out
  }
}
export class AuthError extends CallFailed {}
export class ApiError extends CallFailed {}

const lastLine = (text: string): string =>
  text
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .at(-1) ?? ''

// The failure a finished run stands for, by what it printed.
export function callFailed(r: RunResult, cmd: string[], timeoutMs?: number): CallFailed {
  const said = (r.err || (r.ok ? '' : r.out)).trim()
  const timedOut = r.code === 'ETIMEDOUT'
  const message = timedOut
    ? `no answer in ${Math.round((timeoutMs ?? 0) / 1000)} s`
    : lastLine(said).slice(0, 500) || (r.exit === null ? 'no answer in time' : `exit ${r.exit}`)
  const why = timedOut ? 'failed' : whyFailed(r)
  return why === 'auth' ? new AuthError(message, why, cmd, r.exit, r.out) : new ApiError(message, why, cmd, r.exit, r.out)
}

// Runs cmd and parses what it printed; an empty answer (a POST's) is {}.
export function jsonCall(run: Runner, timeoutMs: number): (cmd: string[]) => Promise<unknown> {
  return async cmd => {
    const r = await run(cmd, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 })
    if (!r.ok) throw callFailed(r, cmd, timeoutMs)
    try {
      return r.out.trim() ? JSON.parse(r.out) : {}
    } catch {
      throw new ApiError('not JSON', 'failed', cmd, r.exit)
    }
  }
}

// What a failed fetch says: why, the message, and for a failed call the
// fields its log line adds (the command's start and exit code).
export function failure(err: unknown): { why: Why; err: string; fields: Fields } {
  const failed = err instanceof CallFailed ? err : null
  return { why: failed?.why ?? 'failed', err: errorMessage(err), fields: failed ? { cmd: failed.cmd.slice(0, 4), exit: failed.exit } : {} }
}

// ------------------------------------------------------------ a repo and its links

export type ForgeKind = 'github' | 'gitlab'
export const KIND_CLI = { github: 'gh', gitlab: 'glab' } as const satisfies Record<ForgeKind, string>

// A project on a host: `project` is its full path (owner/name, group/sub/name).
export type Repo = { kind: ForgeKind; cli: 'gh' | 'glab'; host: string; project: string }
export const repoAt = (kind: ForgeKind, host: string, project: string): Repo => ({ kind, cli: KIND_CLI[kind], host, project })

// [host, path] of a web URL, or null. The host keeps a port the URL names,
// as gh and glab need it in --hostname; the scheme's own is dropped.
export function splitUrl(url: string): [string, string] | null {
  let u: URL
  try {
    u = new URL(url.trim())
  } catch {
    // Not a URL at all, or a port out of range.
    return null
  }
  if (!u.hostname) return null
  const host = u.port ? `${u.hostname}:${u.port}` : u.hostname
  // URL escapes what it doesn't keep as typed (a branch named in any
  // language): the path comes back as written.
  let path = u.pathname
  try {
    path = decodeURIComponent(path)
  } catch {
    // A lone % that escapes nothing: kept as URL gave it.
  }
  return [host, path.replace(/^\/+|\/+$/g, '')]
}

// GitHub or GitLab from a host name alone, or null when the name doesn't say
// (a self-managed host with its own name). Only the first label counts.
export function forHost(host: string): ForgeKind | null {
  const name = host.split(':')[0].toLowerCase()
  const first = name.split('.')[0]
  if (name === 'github.com' || first.includes('github')) return 'github'
  if (name === 'gitlab.com' || first.includes('gitlab')) return 'gitlab'
  return null
}

// The repo and number of a PR or MR link, or null for any other link: the
// path says which (/pull/ or /-/merge_requests/), whatever the host is called.
export function parsePrUrl(url: string): { repo: Repo; number: number } | null {
  const [host, path] = splitUrl(url) ?? ['', '']
  const gh = /^(.+?)\/pull\/(\d+)/.exec(path)
  if (gh) return { repo: repoAt('github', host, gh[1]), number: Number(gh[2]) }
  const gl = /^(.+?)\/-\/merge_requests\/(\d+)/.exec(path)
  if (gl) return { repo: repoAt('gitlab', host, gl[1]), number: Number(gl[2]) }
  return null
}

// The repo and id of a GitLab pipeline or GitHub Actions run link, or null
// for any other link. A /job/<id> or /attempts/<n> tail is fine.
export function parsePipelineUrl(url: string): { repo: Repo; id: number } | null {
  const [host, path] = splitUrl(url) ?? ['', '']
  const gh = /^([^/]+\/[^/]+)\/actions\/runs\/(\d+)/.exec(path)
  if (gh) return { repo: repoAt('github', host, gh[1]), id: Number(gh[2]) }
  const gl = /^(.+?)\/-\/pipelines\/(\d+)/.exec(path)
  if (gl) return { repo: repoAt('gitlab', host, gl[1]), id: Number(gl[2]) }
  return null
}

// [host, project] of a git remote, without its port.
export function parseRemote(url: string): [string, string] {
  const s = url.trim()
  // Only a URL with a scheme has a port: in scp form (git@host:42/proj.git)
  // what follows the colon is the path.
  const m = /^\w+:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/.exec(s) ?? /^(?:[^@/]+@)?([^/:]+):(?!\/\/)(.+?)(?:\.git)?\/?$/.exec(s)
  return m ? [m[1], m[2]] : ['', '']
}

// What to tell the user when the host refused the CLI's login, or it has
// none there.
export function loginHint(cli: string, host: string): string {
  const where = host ? ` to ${host}` : ''
  const login = `${cli} auth login${host ? ` --hostname ${host}` : ''}`
  return `${cli} isn't logged in${where}, or its token lacks a permission this needs. Run \`${login}\` in a terminal (the README's Tokens section lists the permissions), then try again`
}

// GitLab takes a project's path as one segment, every / in it escaped.
export const quote = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
export const projectPath = (r: Pick<Repo, 'project'>): string => `projects/${quote(r.project)}`

// A merged-results pipeline's or a merge train's ref: it tests a merge
// commit made for the MR, not the MR's head itself.
export const MERGE_REF = /^refs\/merge-requests\/(\d+)\/(?:merge|train)$/

// ------------------------------------------------------------ calls

// One gh or glab command: its stdout, or a CallFailed.
export type Call = (cmd: string[], cwd?: string) => Promise<string>

// The program runner a Call is made from: dominusd's process groups, a
// watcher's plain run, a test's fake.
export type Exec = (args: string[], opts: { cwd?: string; timeoutMs: number }) => Promise<RunResult>

// A Call over exec, each command given timeoutMs() to finish. A failure is
// logged whole, since its error keeps only the last line.
export function cliCall(exec: Exec, log: Pick<Logger, 'debug' | 'warn' | 'enabled'>, timeoutMs: () => number): Call {
  return async (cmd, cwd) => {
    const started = performance.now()
    const ms = timeoutMs()
    const r = await exec(cmd, { timeoutMs: ms, ...(cwd ? { cwd } : {}) })
    const took = Math.round(performance.now() - started)
    if (!r.ok) {
      log.warn('command failed', { cmd, exit: r.exit, ms: took, err: (r.err || r.out).trim().slice(-4000) })
      throw callFailed(r, cmd, ms)
    }
    if (log.enabled('debug')) log.debug('command ran', { cmd, ms: took })
    return r.out
  }
}

const parse = (out: string): unknown => (out.trim() ? JSON.parse(out) : null)

// One GET; an empty answer is null.
export async function api(call: Call, r: Repo, path: string): Promise<unknown> {
  return parse(await call([r.cli, 'api', '--hostname', r.host, path]))
}

// Every page of a list, 100 at a time, until a short page. `key` names the
// list in an answer that wraps it (GitHub's {jobs: [...]}).
export async function pages(call: Call, r: Repo, path: string, key?: string): Promise<unknown[]> {
  const items: unknown[] = []
  const sep = path.includes('?') ? '&' : '?'
  for (let page = 1; ; page++) {
    const data = await api(call, r, `${path}${sep}per_page=100&page=${page}`)
    const batch = key ? (data as Record<string, unknown> | null)?.[key] : data
    const list = Array.isArray(batch) ? batch : []
    items.push(...list)
    if (list.length < 100) return items
  }
}

// Whether a pipeline on `ref` at `sha` tests MR `iid`'s head commit `head`:
// its own sha, or for a merged-results pipeline or merge train, a merge
// commit with the head among its parents. `parents` reads a commit's.
export async function testsHead(parents: (sha: string) => Promise<unknown[]>, iid: number | string, ref: string, sha: string, head: string): Promise<boolean> {
  if (sha && sha === head) return true
  const m = MERGE_REF.exec(ref || '')
  if (!m || m[1] !== String(iid) || !sha || !head) return false
  return (await parents(sha)).includes(head)
}

// A commit's parents on GitLab.
export async function commitParents(call: Call, r: Repo, sha: string): Promise<unknown[]> {
  const commit = await api(call, r, `${projectPath(r)}/repository/commits/${sha}`)
  const parents = (commit as { parent_ids?: unknown } | null)?.parent_ids
  return Array.isArray(parents) ? parents : []
}
