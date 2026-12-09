// What the proposal kinds need from GitHub and GitLab beyond core/forge.ts:
// the PR a proposal names, a call bounded by the approval's deadline, a
// POST, the PR's head now, and git run so that nothing in an agent's
// worktree can name a program for it to start. Every program runs through
// the Exec the kind was handed (dominusd's process groups, a test's fake),
// never spawned here.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ApiError, AuthError, type Call, type Repo, api, cliCall, commitParents, loginHint, parsePipelineUrl, parsePrUrl, projectPath, testsHead as testsHeadWith } from '../../core/forge.ts'
import { logger } from '../../core/log.ts'
import type { Clock, Exec, PrInfo, Stored } from './types.ts'
import { ProposeError } from './types.ts'


export const log = logger('approvals')

// A git command that failed: `code` is its exit status (-1 when it was
// stopped), since exit 1 is often an answer its caller expects.
export class GitError extends Error {
  readonly code: number
  constructor(message: string, code: number) {
    super(message)
    this.code = code
  }
}

// What a call runs with. Proposing has no clock; approving has the
// approval's deadline, which bounds every call so none outlives it.
export type Caller = { exec: Exec; clock?: Clock }
export type Sender = { exec: Exec; clock: Clock }

const MAX_S = 120

export const timeoutMs = (clock?: Clock): number => Math.round(Math.min(MAX_S, Math.max(1, clock ? clock.left() : MAX_S)) * 1000)

// gh and glab for this caller, each call inside its deadline.
export const call = (cx: Caller): Call => cliCall(cx.exec, log, () => timeoutMs(cx.clock))

// Lines of a command's output or a comment's text.
export const lines = (s: string): string[] => {
  const out = s.split(/\r\n|\n|\r/)
  if (out.at(-1) === '') out.pop()
  return out
}

export const words = (s: string): string[] => s.split(/\s+/).filter(Boolean)

// A value from a forge's answer as text: '' for none.
export const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v))

// ------------------------------------------------------------ links

export function parseUrl(url: string): { repo: Repo; number: number } {
  const parsed = parsePrUrl(url)
  if (!parsed) throw new ProposeError(422, 'invalid', `Not a PR or MR link: ${url}`, 'prUrl')
  return parsed
}

// The PR as every proposal names it.
export function prInfo(url: string): PrInfo & { host: string; project: string; number: number } {
  const { repo: f, number } = parseUrl(url)
  const github = f.kind === 'github'
  return {
    key: `${f.host}/${f.project}#${number}`,
    url,
    host: f.host,
    project: f.project,
    number,
    forge: f.kind,
    repo: f.project.split('/').at(-1) ?? f.project,
    ref: `${github ? '#' : '!'}${number}`,
  }
}

// A pipeline or Actions run outside a PR, as every proposal names it: `key`
// is host/project/pipelines/<id>, `number` the pipeline's id.
export function pipeInfo(url: string): PrInfo & { host: string; project: string; number: number } {
  const parsed = parsePipelineUrl(url)
  if (!parsed) throw new ProposeError(422, 'invalid', `Not a GitLab pipeline or GitHub Actions run link: ${url}`, 'pipelineUrl')
  const { repo: f, id } = parsed
  return {
    key: `${f.host}/${f.project}/pipelines/${id}`,
    url,
    host: f.host,
    project: f.project,
    number: id,
    forge: f.kind,
    repo: f.project.split('/').at(-1) ?? f.project,
    ref: `${f.kind === 'github' ? 'run' : 'pipeline'} #${id}`,
    isPipeline: true,
  }
}

// The repo a stored proposal is about, from its own link: a PR's number, or
// a pipeline's id.
export function forgeOf(p: Stored): { repo: Repo; number: number } {
  const url = String(p.pr?.url ?? '')
  if (p.pr?.isPipeline) {
    const pipe = parsePipelineUrl(url)
    if (pipe) return { repo: pipe.repo, number: pipe.id }
  }
  const parsed = parsePrUrl(url)
  if (!parsed) throw new Error('The proposal names no PR or MR; propose it again')
  return parsed
}

// The PR's link from a request, checked.
export function prUrlOf(req: Record<string, unknown>): string {
  const url = req.prUrl
  if (typeof url !== 'string' || !url.trim()) throw new ProposeError(422, 'invalid', 'prUrl must be a GitHub PR or GitLab MR link', 'prUrl')
  return url
}

// What a job or a notice is about: a PR (prUrl) or a pipeline outside one
// (pipelineUrl), exactly one of them.
export function targetOf(req: Record<string, unknown>): PrInfo & { host: string; project: string; number: number } {
  const has = (k: string) => typeof req[k] === 'string' && (req[k] as string).trim() !== ''
  if (has('prUrl') && has('pipelineUrl')) throw new ProposeError(422, 'invalid', 'Give prUrl or pipelineUrl, not both', 'pipelineUrl')
  if (has('pipelineUrl')) return pipeInfo(String(req.pipelineUrl))
  return prInfo(prUrlOf(req))
}

export const tokenHint = (p: Pick<Stored, 'pr'>): string => {
  const pr = (p.pr ?? {}) as Partial<PrInfo>
  return loginHint(pr.forge === 'github' ? 'gh' : 'glab', String(pr.host ?? ''))
}

export const proj = projectPath

// ------------------------------------------------------------ calls

// A call that changes something, which isn't started without the time to
// finish it. `typed` go as -F, which gh and glab send as numbers.
export async function send(cx: Sender, f: Repo, path: string, method = 'POST', fields: Record<string, unknown> = {}, typed: Record<string, unknown> = {}): Promise<unknown> {
  if (method !== 'GET') cx.clock.inTime('sending it')
  const cmd = [f.cli, 'api', '--hostname', f.host, '-X', method, path]
  for (const [k, v] of Object.entries(fields)) cmd.push('-f', `${k}=${text(v)}`)
  for (const [k, v] of Object.entries(typed)) cmd.push('-F', `${k}=${text(v)}`)
  const out = await call(cx)(cmd)
  return out.trim() ? JSON.parse(out) : null
}

// A call whose body is JSON with objects in it, such as a GitLab diff
// comment's `position`. glab has no key[sub]=v syntax: -f 'position[x]=v'
// sends a key literally named "position[x]", which GitLab ignores, posting
// the comment as a plain one. The body goes in a file of its own (exec has
// no stdin), removed once the call is done.
export async function sendJson(cx: Sender, f: Repo, path: string, body: Record<string, unknown>, method = 'POST'): Promise<unknown> {
  cx.clock.inTime('sending it')
  const dir = mkdtempSync(join(tmpdir(), 'dominus-body-'))
  try {
    const file = join(dir, 'body.json')
    writeFileSync(file, JSON.stringify(body), { mode: 0o600 })
    const out = await call(cx)([f.cli, 'api', '--hostname', f.host, '-X', method, path, '-H', 'Content-Type: application/json', '--input', file])
    return out.trim() ? JSON.parse(out) : null
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Whether a pipeline on `ref` at `sha` tests MR `iid`'s head commit `head`.
export const testsHead = (cx: Caller, f: Repo, iid: number | string, ref: string, sha: string, head: string): Promise<boolean> =>
  testsHeadWith(s => commitParents(call(cx), f, s), iid, ref, sha, head)

// The PR's head commit as the forge has it now.
export async function headNow(cx: Caller, f: Repo, number: number | string): Promise<string> {
  const v = f.kind === 'github' ? await api(call(cx), f, `repos/${f.project}/pulls/${number}`) : await api(call(cx), f, `${proj(f)}/merge_requests/${number}`)
  const o = (v ?? {}) as { head?: { sha?: unknown }; sha?: unknown }
  const sha = f.kind === 'github' ? o.head?.sha : o.sha
  if (typeof sha !== 'string' || !sha) throw new ApiError(`${f.cli} gave no head commit for ${f.project}${f.kind === 'github' ? '#' : '!'}${number}`, 'failed', [], 0)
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
    const all = lines(err)
    // A push's "failed to push some refs" comes last: why is in the remote's
    // words or the rejected ref's line before it.
    const why = all.find(l => /^\s*(remote:|!)/.test(l))?.trim() ?? all.at(-1) ?? ''
    const fields = { cmd: ['git', args[0]], exit: r.exit, err: err.slice(-2000) }
    if (r.exit === 1) log.debug('git failed', fields)
    else log.warn('git failed', fields)
    throw new GitError(why || `git ${args[0]} failed`, r.exit ?? -1)
  }
  return r.out.trim()
}

// ------------------------------------------------------------ failures

// A failure while proposing, as the API answers it: a refused login says how
// to log in; what the forge or git said is the message.
export async function proposing<T>(url: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof ProposeError) throw e
    if (e instanceof AuthError) {
      const parsed = parsePrUrl(url) ?? parsePipelineUrl(url)
      const hint = parsed ? `${loginHint(parsed.repo.cli, parsed.repo.host)} ` : ''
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
