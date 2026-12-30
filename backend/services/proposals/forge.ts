import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ApiError, AuthError, type Call, ForgeKind, type Repo, Why, api, cliCall, commitParents, loginHint, parsePipelineUrl, parsePrUrl, projectPath, testsHead as testsHeadWith } from '../../core/forge.ts'
import { LIST_FILTERS, SAFE_GIT, withoutRepoFilters } from '../../core/git.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { rec } from '../../core/json.ts'
import { prLabel, prRef } from '../../core/pr-label.ts'
import { t } from '../../core/text.ts'
import { multipart, typeOf } from './pictures.ts'
import type { Clock, Exec, PrInfo, Stored } from './types.ts'
import { OnlyUserError, ProposeError } from './types.ts'


export const log = logger('approvals')

export class GitError extends Error {
  readonly code: number
  constructor(message: string, code: number) {
    super(message)
    this.code = code
  }
}

export type Caller = { exec: Exec; clock?: Clock }
export type Sender = { exec: Exec; clock: Clock }

export const MAX_S = 120

export const timeoutMs = (clock?: Clock): number => Math.round(Math.min(MAX_S, Math.max(1, clock ? clock.left() : MAX_S)) * 1000)

export const call = (cx: Caller): Call => cliCall(cx.exec, log, () => timeoutMs(cx.clock))

export const lines = (s: string): string[] => {
  const out = s.split(/\r\n|\n|\r/)
  if (out.at(-1) === '') out.pop()
  return out
}

export const words = (s: string): string[] => s.split(/\s+/).filter(Boolean)

export const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v))

export function parseUrl(url: string): { repo: Repo; number: number } {
  const parsed = parsePrUrl(url)
  if (!parsed) throw new ProposeError(422, 'invalid', `Not a PR link: ${url}`, 'prUrl')
  return parsed
}

export function prInfo(url: string): PrInfo & { host: string; project: string; number: number } {
  const { repo: f, number } = parseUrl(url)
  return {
    key: `${f.host}/${f.project}#${number}`,
    url,
    host: f.host,
    project: f.project,
    number,
    forge: f.kind,
    repo: f.project.split('/').at(-1) ?? f.project,
    ref: prRef(f.kind, number),
  }
}

function pipeInfo(url: string): PrInfo & { host: string; project: string; number: number } {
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
    ref: `${f.kind === ForgeKind.Github ? 'run' : 'pipeline'} #${id}`,
    isPipeline: true,
  }
}

export function forgeOf(p: Stored): { repo: Repo; number: number } {
  const url = String(p.pr?.url ?? '')
  if (p.pr?.isPipeline) {
    const pipe = parsePipelineUrl(url)
    if (pipe) return { repo: pipe.repo, number: pipe.id }
  }
  const parsed = parsePrUrl(url)
  if (!parsed) throw new Error('The proposal names no PR; propose it again')
  return parsed
}

export function prUrlOf(req: Record<string, unknown>): string {
  const url = req.prUrl
  if (typeof url !== 'string' || !url.trim()) throw new ProposeError(422, 'invalid', 'prUrl must be a GitHub or GitLab PR link', 'prUrl')
  return url
}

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

export async function send(cx: Sender, f: Repo, path: string, method = 'POST', fields: Record<string, unknown> = {}, typed: Record<string, unknown> = {}): Promise<unknown> {
  if (method !== 'GET') cx.clock.inTime('sending it')
  const cmd = [f.cli, 'api', '--hostname', f.host, '-X', method, path]
  for (const [k, v] of Object.entries(fields)) cmd.push('-f', `${k}=${text(v)}`)
  for (const [k, v] of Object.entries(typed)) cmd.push('-F', `${k}=${text(v)}`)
  const out = await call(cx)(cmd)
  return out.trim() ? JSON.parse(out) : null
}

async function sendBody(cx: Sender, f: Repo, path: string, body: Uint8Array | string, type: string, method: string): Promise<unknown> {
  const dir = mkdtempSync(join(tmpdir(), 'dominus-body-'))
  try {
    const file = join(dir, 'body')
    writeFileSync(file, body, { flag: 'wx', mode: 0o600 })
    const out = await call(cx)([f.cli, 'api', '--hostname', f.host, '-X', method, path, '-H', `Content-Type: ${type}`, '--input', file])
    return out.trim() ? JSON.parse(out) : null
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function sendJson(cx: Sender, f: Repo, path: string, body: Record<string, unknown>, method = 'POST'): Promise<unknown> {
  cx.clock.inTime('sending it')
  return sendBody(cx, f, path, JSON.stringify(body), 'application/json', method)
}

const NOT_SENT = /error connecting to|check your internet connection|no such host|connection refused|network is unreachable|dial tcp/i
const isUnanswered = (e: unknown): boolean => e instanceof SyntaxError || (e instanceof ApiError && (e.http ? e.http >= 500 : e.why === Why.Failed && !NOT_SENT.test(e.message)))

export async function posting<T>(p: Stored, post: () => Promise<T>): Promise<T> {
  try {
    return await post()
  } catch (e) {
    if (!isUnanswered(e)) throw e
    log.warn('post got no answer', { id: p.id, kind: p.kind, err: e })
    throw new OnlyUserError(t('approvals.unanswered', { err: errorMessage(e), ref: prLabel(text(p.pr.ref)) }))
  }
}

export async function uploadFile(cx: Sender, f: Repo, name: string, data: Uint8Array): Promise<string> {
  cx.clock.inTime('uploading the attachments')
  const form = multipart(name, data)
  const url = rec(await sendBody(cx, f, `${proj(f)}/uploads`, form.body, form.type, 'POST')).url
  if (typeof url !== 'string' || !url) throw new Error(`GitLab gave no link for ${name}, so nothing was posted`)
  return url
}

export class PictureRefused extends Error {
  readonly said: string
  constructor(name: string, reason: string) {
    super(`GitHub refused ${name}, so nothing was posted: ${reason}`)
    this.said = `GitHub refused ${name} (${reason})`
  }
}

const isRefusal = (e: ApiError): boolean => e.why === Why.Failed && e.http >= 400 && e.http < 500 && e.http !== 408

export async function uploadGithubPicture(cx: Sender, f: Repo, repoId: unknown, name: string, data: Uint8Array): Promise<string> {
  cx.clock.inTime('uploading the attachments')
  if (typeof repoId !== 'number') throw new Error(`GitHub gave no id for ${f.project}, so nothing was posted`)
  const query = new URLSearchParams({ name, content_type: typeOf(data), repository_id: String(repoId) })
  let sent: unknown
  try {
    sent = await sendBody(cx, f, `https://uploads.${f.host}/user-attachments/assets?${query}`, data, 'application/octet-stream', 'POST')
  } catch (e) {
    if (e instanceof ApiError && isRefusal(e)) throw new PictureRefused(name, e.http === 404 ? `a picture needs write access to ${f.project}` : e.message)
    throw e
  }
  const url = rec(sent).url
  if (typeof url !== 'string' || !/^https:\/\//.test(url)) throw new Error(`GitHub gave no link for ${name}, so nothing was posted`)
  return url
}

export const testsHead = (cx: Caller, f: Repo, iid: number | string, ref: string, sha: string, head: string): Promise<boolean> =>
  testsHeadWith(s => commitParents(call(cx), f, s), iid, ref, sha, head)

export async function headNow(cx: Caller, f: Repo, number: number | string): Promise<string> {
  const v = f.kind === ForgeKind.Github ? await api(call(cx), f, `repos/${f.project}/pulls/${number}`) : await api(call(cx), f, `${proj(f)}/merge_requests/${number}`)
  const o = (v ?? {}) as { head?: { sha?: unknown }; sha?: unknown }
  const sha = f.kind === ForgeKind.Github ? o.head?.sha : o.sha
  if (typeof sha !== 'string' || !sha) throw new ApiError(`${f.cli} gave no head commit for ${f.project}${prRef(f.kind, number)}`, Why.Failed, [], 0)
  return sha
}

export async function git(cx: Caller, cwd: string, ...args: string[]): Promise<string> {
  const r = await cx.exec(['git', ...SAFE_GIT, '-C', cwd, ...args], { timeoutMs: timeoutMs(cx.clock) })
  if (!r.ok) {
    const err = (r.err || r.out).trim()
    const all = lines(err)
    const why = all.find(l => /^\s*(remote:|!)/.test(l))?.trim() ?? all.at(-1) ?? ''
    const fields = { cmd: ['git', args[0]], exit: r.exit, err: err.slice(-2000) }
    if (r.exit === 1) log.debug('git failed', fields)
    else log.warn('git failed', fields)
    throw new GitError(why || `git ${args[0]} failed`, r.exit ?? -1)
  }
  return r.out.trim()
}

export async function isDirty(cx: Caller, worktree: string): Promise<boolean> {
  const listed = await cx.exec(['git', ...SAFE_GIT, '-C', worktree, ...LIST_FILTERS], { timeoutMs: timeoutMs(cx.clock) })
  if (!listed.ok && listed.exit !== 1) throw new GitError((listed.err || listed.out).trim() || 'git config failed', listed.exit ?? -1)
  return (await git(cx, worktree, ...withoutRepoFilters(listed.out), 'status', '--porcelain', '--untracked-files=no')) !== ''
}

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
    if (e instanceof SyntaxError) throw new ProposeError(422, 'forge-failed', `The forge answered in a shape this doesn’t read (${e.message})`)
    throw e
  }
}

export async function running<T>(p: Stored, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof AuthError) throw new Error(`${tokenHint(p)} (${e.message})`)
    throw e
  }
}
