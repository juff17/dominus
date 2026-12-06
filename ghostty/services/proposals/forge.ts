// What the proposal kinds need from GitHub and GitLab, through gh and glab,
// and from git: the PR a link names, one API call, every page of a list, a
// POST, the PR's head now, and git run so that nothing in an agent's worktree
// can name a program for it to start. Every program runs through the Exec the kind was handed (dominusd's process
// groups, a test's fake), never spawned here, and no token is read: gh and
// glab use their own login for the host.

import { logger } from '../../core/log.ts'
import type { Clock, Exec, PrInfo, Stored } from './types.ts'
import { ProposeError } from './types.ts'

export const log = logger('approvals')

// The host refused the CLI's login, or it has none there.
export class AuthError extends Error {}

// Any other failed gh or glab call.
export class ApiError extends Error {}

// A git command that failed: `code` is its exit status (-1 when it was
// stopped), since exit 1 is often an answer its caller expects.
export class GitError extends Error {
  readonly code: number
  constructor(message: string, code: number) {
    super(message)
    this.code = code
  }
}

// A refused token, or none at all: gh and glab then ask you to log in.
export const REFUSED = /HTTP 401\b|Bad credentials|Unauthorized|(gh|glab) auth login|(GH|GITHUB|GITLAB)_TOKEN environment variable/i

export type ForgeKind = 'github' | 'gitlab'
export type Forge = { kind: ForgeKind; cli: 'gh' | 'glab'; host: string; project: string }

// What a call runs with. Proposing has no clock; approving has the
// approval's deadline, which bounds every call so none outlives it.
export type Caller = { exec: Exec; clock?: Clock }
export type Sender = { exec: Exec; clock: Clock }

const MAX_S = 120

export const timeoutMs = (clock?: Clock): number => Math.round(Math.min(MAX_S, Math.max(1, clock ? clock.left() : MAX_S)) * 1000)

// ------------------------------------------------------------ Python's text rules

// str.splitlines: \r\n and every other line break Python knows, \v, \f and
// the Unicode separators among them.
export function splitLines(s: string): string[] {
  if (!s) return []
  const parts = s.split(/\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/)
  if (parts.at(-1) === '') parts.pop()
  return parts
}

// Python's truthiness, for the `a or b` that picks a stored field: an empty
// dict, list or string is as false as None.
export function truthy(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0
  if (v && typeof v === 'object') return Object.keys(v).length > 0
  return Boolean(v)
}

// `a or b or c`: the first truthy value, else the last.
export const pyOr = (...vs: unknown[]): unknown => vs.find(truthy) ?? vs.at(-1)

// str(v) for what a forge answers, as Python prints it: None, True and
// False, the form titles and stored fields are written in.
export function pyStr(v: unknown): string {
  if (v === null || v === undefined) return 'None'
  if (v === true) return 'True'
  if (v === false) return 'False'
  return String(v)
}

// repr(s) of a string, for messages that quote what the agent sent.
export function repr(s: unknown): string {
  const text = String(s)
  const q = text.includes("'") && !text.includes('"') ? '"' : "'"
  const body = text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')
  return `${q}${q === "'" ? body.replace(/'/g, "\\'") : body}${q}`
}

// urllib.parse.quote(s, safe=''): GitLab takes a project's path as one
// segment, every / in it escaped.
export const quote = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

// ------------------------------------------------------------ links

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
  return [host, u.pathname.replace(/^\/+|\/+$/g, '')]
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

const forge = (kind: ForgeKind, host: string, project: string): Forge => ({ kind, cli: kind === 'github' ? 'gh' : 'glab', host, project })

// The forge and number of a PR or MR link, or null for any other link: the
// path says which (/pull/ or /-/merge_requests/), whatever the host is called.
export function parsePrUrl(url: string): { forge: Forge; number: number } | null {
  const [host, path] = splitUrl(url) ?? ['', '']
  const gh = /^(.+?)\/pull\/(\d+)/.exec(path)
  if (gh) return { forge: forge('github', host, gh[1]), number: Number(gh[2]) }
  const gl = /^(.+?)\/-\/merge_requests\/(\d+)/.exec(path)
  if (gl) return { forge: forge('gitlab', host, gl[1]), number: Number(gl[2]) }
  return null
}

export function parseUrl(url: string): { forge: Forge; number: number } {
  const parsed = parsePrUrl(url)
  if (!parsed) throw new ProposeError(422, 'invalid', `Not a PR or MR link: ${url}`, 'prUrl')
  return parsed
}

// The PR as every proposal names it.
export function prInfo(url: string): PrInfo & { host: string; project: string; number: number } {
  const { forge: f, number } = parseUrl(url)
  const github = f.kind === 'github'
  return {
    key: `${f.host}/${f.project}#${number}`,
    url,
    host: f.host,
    project: f.project,
    number,
    forge: github ? 'github' : 'gitlab',
    repo: f.project.split('/').at(-1) ?? f.project,
    ref: `${github ? '#' : '!'}${number}`,
  }
}

// The forge a stored proposal is about, from its own link.
export function forgeOf(p: Stored): { forge: Forge; number: number } {
  const parsed = parsePrUrl(String(p.pr?.url ?? ''))
  if (!parsed) throw new Error('The proposal names no PR or MR; propose it again')
  return parsed
}

// The PR's link from a request, checked.
export function prUrlOf(req: Record<string, unknown>): string {
  const url = req.prUrl
  if (typeof url !== 'string' || !url.trim()) throw new ProposeError(422, 'invalid', 'prUrl must be a GitHub PR or GitLab MR link', 'prUrl')
  return url
}

// What to tell the user when the host refused the CLI's login, or it has
// none there.
export function loginHint(cli: string, host: string): string {
  const where = host ? ` to ${host}` : ''
  const login = `${cli} auth login${host ? ` --hostname ${host}` : ''}`
  return `${cli} isn't logged in${where}, or its token lacks a permission this needs. Run \`${login}\` in a terminal (the README's Tokens section lists the permissions), then try again`
}

export const tokenHint = (p: Pick<Stored, 'pr'>): string => {
  const pr = (p.pr ?? {}) as Partial<PrInfo>
  return loginHint(pr.forge === 'github' ? 'gh' : 'glab', String(pr.host ?? ''))
}

// ------------------------------------------------------------ calls

// stdout of cmd, or AuthError / ApiError carrying stderr's last line. The
// failure is logged whole.
export async function run(cx: Caller, cmd: string[], cwd?: string): Promise<string> {
  const started = performance.now()
  const r = await cx.exec(cmd, { timeoutMs: timeoutMs(cx.clock), ...(cwd ? { cwd } : {}) })
  const ms = Math.round(performance.now() - started)
  if (!r.ok) {
    const err = (r.err || r.out).trim()
    const last = err ? (splitLines(err).at(-1) ?? err) : r.exit === null ? 'no answer in time' : `exit ${r.exit}`
    log.warn('command failed', { cmd, exit: r.exit, ms, err: err.slice(-4000) })
    if (REFUSED.test(err)) throw new AuthError(last)
    throw new ApiError(last)
  }
  if (log.enabled('debug')) log.debug('command ran', { cmd, ms })
  return r.out
}

const parse = (out: string): unknown => (out.trim() ? JSON.parse(out) : null)

// One GET; an empty answer is null.
export async function api(cx: Caller, f: Forge, path: string): Promise<unknown> {
  return parse(await run(cx, [f.cli, 'api', '--hostname', f.host, path]))
}

// Every page of a list, 100 at a time, until a short page.
export async function pages(cx: Caller, f: Forge, path: string, key?: string): Promise<unknown[]> {
  const items: unknown[] = []
  const sep = path.includes('?') ? '&' : '?'
  for (let page = 1; ; page++) {
    const data = await api(cx, f, `${path}${sep}per_page=100&page=${page}`)
    const batch = key ? (data as Record<string, unknown> | null)?.[key] : data
    const list = Array.isArray(batch) ? batch : []
    items.push(...list)
    if (list.length < 100) return items
  }
}

// A call that changes something, which isn't started without the time to
// finish it. `typed` go as -F, which gh and glab send as numbers.
export async function send(cx: Sender, f: Forge, path: string, method = 'POST', fields: Record<string, unknown> = {}, typed: Record<string, unknown> = {}): Promise<unknown> {
  if (method !== 'GET') cx.clock.inTime('sending it')
  const cmd = [f.cli, 'api', '--hostname', f.host, '-X', method, path]
  for (const [k, v] of Object.entries(fields)) cmd.push('-f', `${k}=${pyStr(v)}`)
  for (const [k, v] of Object.entries(typed)) cmd.push('-F', `${k}=${pyStr(v)}`)
  return parse(await run(cx, cmd))
}

export const proj = (f: Forge): string => `projects/${quote(f.project)}`

// A merged-results pipeline's or a merge train's ref: it tests a merge
// commit made for the MR, not the MR's head itself.
export const MERGE_REF = /^refs\/merge-requests\/(\d+)\/(?:merge|train)$/

// Whether a pipeline on `ref` at `sha` tests MR `iid`'s head commit `head`:
// its own sha, or for a merged-results pipeline or merge train, a merge
// commit with the head among its parents.
export async function testsHead(cx: Caller, f: Forge, iid: number | string, ref: string, sha: string, head: string): Promise<boolean> {
  if (sha === head) return true
  const m = MERGE_REF.exec(ref || '')
  if (!m || m[1] !== String(iid) || !sha || !head) return false
  const commit = await api(cx, f, `${proj(f)}/repository/commits/${sha}`)
  const parents = (commit as { parent_ids?: unknown } | null)?.parent_ids
  return Array.isArray(parents) && parents.includes(head)
}

// The PR's head commit as the forge has it now.
export async function headNow(cx: Caller, f: Forge, number: number | string): Promise<string> {
  const v = f.kind === 'github' ? await api(cx, f, `repos/${f.project}/pulls/${number}`) : await api(cx, f, `${proj(f)}/merge_requests/${number}`)
  const o = (v ?? {}) as { head?: { sha?: unknown }; sha?: unknown }
  const sha = f.kind === 'github' ? o.head?.sha : o.sha
  if (typeof sha !== 'string' || !sha) throw new ApiError(`${f.cli} gave no head commit for ${f.project}${f.kind === 'github' ? '#' : '!'}${number}`)
  return sha
}

// ------------------------------------------------------------ git

// The worktree is an agent's, and approving runs outside its sandbox: what
// its config or tree could name to run here doesn't (an fsmonitor, hooks
// such as pre-push, an ext:: transport).
export const SAFE_GIT = ['-c', 'core.fsmonitor=', '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.ext.allow=never']

export async function git(cx: Caller, cwd: string, ...args: string[]): Promise<string> {
  const r = await cx.exec(['git', ...SAFE_GIT, '-C', cwd, ...args], { timeoutMs: timeoutMs(cx.clock) })
  if (!r.ok) {
    const err = (r.err || r.out).trim()
    const lines = splitLines(err)
    // A push's "failed to push some refs" comes last: why is in the remote's
    // words or the rejected ref's line before it.
    const why = lines.find(l => /^\s*(remote:|!)/.test(l))?.trim() ?? lines.at(-1) ?? ''
    const fields = { cmd: ['git', args[0]], exit: r.exit, err: err.slice(-2000) }
    if (r.exit === 1) log.debug('git failed', fields)
    else log.warn('git failed', fields)
    throw new GitError(why || `git ${args[0]} failed`, r.exit ?? -1)
  }
  return r.out.trim()
}

export const words = (s: string): string[] => s.split(/\s+/).filter(Boolean)

// ------------------------------------------------------------ failures

// A failure while proposing, as the API answers it: a refused login says how
// to log in; what the forge or git said is the message.
export async function proposing<T>(url: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof ProposeError) throw e
    if (e instanceof AuthError) {
      const parsed = parsePrUrl(url)
      const hint = parsed ? `${loginHint(parsed.forge.cli, parsed.forge.host)} ` : ''
      throw new ProposeError(422, 'forge-failed', `${hint}(${e.message})`)
    }
    if (e instanceof ApiError) throw new ProposeError(422, 'forge-failed', e.message)
    if (e instanceof GitError) throw new ProposeError(422, 'invalid', e.message)
    if (e instanceof SyntaxError) throw new ProposeError(422, 'forge-failed', `The forge answered in a shape this doesn't read (${e.message})`)
    throw e
  }
}

// A failure while approving: a refused login becomes the hint for the
// proposal's own host; the rest go to the tray as they are.
export async function running<T>(p: Stored, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof AuthError) throw new Error(`${tokenHint(p)} (${e.message})`)
    throw e
  }
}
