import { loginCommand } from './cli.ts'
import { type Fields, Level, type Logger, errorMessage, logger, warnOnce } from './log.ts'
import { decodePart } from './parse.ts'
import { inPath, isRunnable } from './paths.ts'
import { LONGEST_LINK, isNumbered } from './pr-label.ts'
import type { RunResult, Runner } from './proc.ts'

const log = logger('forge')

export const ForgeId = { Gh: 'gh', Gl: 'gl' } as const
export type ForgeId = (typeof ForgeId)[keyof typeof ForgeId]
export const CLI = { gh: 'gh', gl: 'glab' } as const satisfies Record<ForgeId, string>

export const Why = { Missing: 'missing', Auth: 'auth', Limited: 'limited', Failed: 'failed' } as const
export type Why = (typeof Why)[keyof typeof Why]

export const keepsData = (why: Why): boolean => why === Why.Failed || why === Why.Limited

export const onPath = (cmd: string, path = process.env.PATH): boolean => inPath(cmd, path).some(isRunnable)

const LIMITED = /rate limit|\bHTTP 429\b|\b429 Too Many|too many requests|submitted too quickly/i
const REFUSED = /HTTP 401\b|\b401\b|bad credentials|unauthori[sz]ed|(gh|glab) auth login|(GH|GITHUB|GITLAB)_TOKEN environment variable|not logged|logged in|authenticat|no token/i

export function whyFailed(r: Pick<RunResult, 'err' | 'exit' | 'code'>): Why {
  if (/ENOENT/.test(r.err) || r.code === 'ENOENT') return Why.Missing
  if (LIMITED.test(r.err)) return Why.Limited
  if (REFUSED.test(r.err)) return Why.Auth
  return Why.Failed
}

export class CallFailed extends Error {
  readonly why: Why
  readonly cmd: string[]
  readonly exit: number | null
  readonly out: string
  readonly http: number
  constructor(message: string, why: Why, cmd: string[], exit: number | null, out = '', http = 0) {
    super(message)
    this.why = why
    this.cmd = cmd
    this.exit = exit
    this.out = out
    this.http = http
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

export function callFailed(r: RunResult, cmd: string[], timeoutMs?: number): CallFailed {
  const said = (r.err || (r.ok ? '' : r.out)).trim()
  const timedOut = r.code === 'ETIMEDOUT'
  const message = timedOut
    ? `no answer in ${Math.round((timeoutMs ?? 0) / 1000)} s`
    : lastLine(said).slice(0, 500) || (r.exit === null ? 'no answer in time' : `exit ${r.exit}`)
  const why = timedOut ? 'failed' : whyFailed(r)
  const http = Number(/\bHTTP (\d{3})\b/.exec(said)?.[1] ?? 0)
  return why === Why.Auth ? new AuthError(message, why, cmd, r.exit, r.out, http) : new ApiError(message, why, cmd, r.exit, r.out, http)
}

const NOT_SENT = /error connecting to|check your internet connection|no such host|connection refused|network is unreachable|dial tcp/i
export const isUnanswered = (e: unknown): boolean => e instanceof SyntaxError || (e instanceof ApiError && (e.http ? e.http >= 500 : e.why === Why.Failed && !NOT_SENT.test(e.message)))

export function listOf(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v)) throw new ApiError(`no list in the answer for ${what}`, Why.Failed, [], 0)
  return v
}

export function jsonCall(run: Runner, timeoutMs: number): (cmd: string[]) => Promise<unknown> {
  return async cmd => {
    const r = await run(cmd, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 })
    if (!r.ok) throw callFailed(r, cmd, timeoutMs)
    try {
      return r.out.trim() ? JSON.parse(r.out) : {}
    } catch {
      throw new ApiError('not JSON', Why.Failed, cmd, r.exit)
    }
  }
}

export function failure(err: unknown): { why: Why; err: string; fields: Fields } {
  const failed = err instanceof CallFailed ? err : null
  return { why: failed?.why ?? Why.Failed, err: errorMessage(err), fields: failed ? { cmd: failed.cmd.slice(0, 4), exit: failed.exit } : {} }
}

export const ForgeKind = { Github: 'github', Gitlab: 'gitlab' } as const
export type ForgeKind = (typeof ForgeKind)[keyof typeof ForgeKind]
const KIND_CLI = { github: 'gh', gitlab: 'glab' } as const satisfies Record<ForgeKind, string>

export type Repo = { kind: ForgeKind; cli: 'gh' | 'glab'; host: string; project: string }
export const repoAt = (kind: ForgeKind, host: string, project: string): Repo => ({ kind, cli: KIND_CLI[kind], host, project })

export function splitUrl(url: string): [string, string] | null {
  if (url.length > LONGEST_LINK) return null
  const u = URL.parse(url.trim())
  if (!u?.hostname) return null
  const host = u.port ? `${u.hostname}:${u.port}` : u.hostname
  const path = decodePart(u.pathname)
  if (!path.ok) warnOnce(log, 'link not decoded', path.err, { host })
  return [host, (path.ok ? path.value : u.pathname).replace(/^\/+|\/+$/g, '')]
}

export function forHost(host: string): ForgeKind | null {
  const name = host.split(':')[0].toLowerCase()
  const first = name.split('.')[0]
  if (name === 'github.com' || first.includes('github')) return ForgeKind.Github
  if (name === 'gitlab.com' || first.includes('gitlab')) return ForgeKind.Gitlab
  return null
}

export function parsePrUrl(url: string): { repo: Repo; number: number } | null {
  const [host, path] = splitUrl(url) ?? ['', '']
  const gh = /^(.+?)\/pull\/(\d+)/.exec(path)
  if (gh && isNumbered(gh[1], gh[2])) return { repo: repoAt(ForgeKind.Github, host, gh[1]), number: Number(gh[2]) }
  const gl = /^(.+?)\/-\/merge_requests\/(\d+)/.exec(path)
  if (gl && isNumbered(gl[1], gl[2])) return { repo: repoAt(ForgeKind.Gitlab, host, gl[1]), number: Number(gl[2]) }
  return null
}

export function parsePipelineUrl(url: string): { repo: Repo; id: number } | null {
  const [host, path] = splitUrl(url) ?? ['', '']
  const gh = /^([^/]+\/[^/]+)\/actions\/runs\/(\d+)/.exec(path)
  if (gh && isNumbered(gh[1], gh[2])) return { repo: repoAt(ForgeKind.Github, host, gh[1]), id: Number(gh[2]) }
  const gl = /^(.+?)\/-\/pipelines\/(\d+)/.exec(path)
  if (gl && isNumbered(gl[1], gl[2])) return { repo: repoAt(ForgeKind.Gitlab, host, gl[1]), id: Number(gl[2]) }
  return null
}

export function parseRemote(url: string): [string, string] {
  const s = url.trim()
  const m = /^\w+:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/.exec(s) ?? /^(?:[^@/]+@)?([^/:]+):(?!\/\/)(.+?)(?:\.git)?\/?$/.exec(s)
  return m ? [m[1], m[2]] : ['', '']
}

export function loginHint(cli: string, host: string): string {
  const where = host ? ` to ${host}` : ''
  const known = cli === 'gh' || cli === 'glab'
  const login = `${known ? loginCommand(cli, '') : `${cli} auth login`}${host ? ` --hostname ${host}` : ''}`
  const page = known ? ` or press Log in in Settings › ${cli === 'gh' ? 'GitHub' : 'GitLab'}` : ''
  return `${cli} isn’t logged in${where}, or its token lacks a permission this needs. Run \`${login}\` in a terminal${page} (the README’s Tokens section lists the permissions), then try again`
}

export const quote = (s: string): string => encodeURIComponent(s.toWellFormed()).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
export const projectPath = (r: Pick<Repo, 'project'>): string => `projects/${quote(r.project)}`

export const MERGE_REF = /^refs\/merge-requests\/(\d+)\/(?:merge|train)$/

export type Call = (cmd: string[], cwd?: string) => Promise<string>

export type Exec = (args: string[], opts: { cwd?: string; timeoutMs: number }) => Promise<RunResult>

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
    if (log.enabled(Level.Debug)) log.debug('command ran', { cmd, ms: took })
    return r.out
  }
}

const parse = (out: string): unknown => (out.trim() ? JSON.parse(out) : null)

export async function api(call: Call, r: Repo, path: string): Promise<unknown> {
  return parse(await call([r.cli, 'api', '--hostname', r.host, path]))
}

export async function pages(call: Call, r: Repo, path: string, key?: string): Promise<unknown[]> {
  const items: unknown[] = []
  const sep = path.includes('?') ? '&' : '?'
  for (let page = 1; ; page++) {
    const data = await api(call, r, `${path}${sep}per_page=100&page=${page}`)
    const list = listOf(key ? (data as Record<string, unknown> | null)?.[key] : data, path)
    items.push(...list)
    if (list.length < 100) return items
  }
}

export async function testsHead(parents: (sha: string) => Promise<unknown[]>, iid: number | string, ref: string, sha: string, head: string): Promise<boolean> {
  if (sha && sha === head) return true
  const m = MERGE_REF.exec(ref || '')
  if (!m || m[1] !== String(iid) || !sha || !head) return false
  return (await parents(sha)).includes(head)
}

export async function commitParents(call: Call, r: Repo, sha: string): Promise<unknown[]> {
  const commit = await api(call, r, `${projectPath(r)}/repository/commits/${sha}`)
  const parents = (commit as { parent_ids?: unknown } | null)?.parent_ids
  return Array.isArray(parents) ? parents : []
}
