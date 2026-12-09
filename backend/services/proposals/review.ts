// review's kinds: a comment the reviewer drafts on someone else's PR, posted
// only once the user approves it, edited or as it is. `comment` goes on one
// line of the diff; `general` on the PR or MR as a whole, for a finding no
// one line holds.

import { createHash } from 'node:crypto'

import { isRecord, rec, str } from '../../core/json.ts'
import { ApiError, AuthError, type Repo, api, parsePrUrl } from '../../core/forge.ts'
import { type Caller, type Sender, call, forgeOf, headNow, lines, log, parseUrl, prInfo, prUrlOf, proj, proposing, running, send, sendJson } from './forge.ts'
import { headed, prBranch, subjectOf } from './headline.ts'
import type { Kind, ProposeCx, Ran, Stored, Who } from './types.ts'
import { ProposeError } from './types.ts'

const invalid = (message: string, field = ''): ProposeError => new ProposeError(422, 'invalid', message, field)

type Side = 'RIGHT' | 'LEFT'

// The diff the reviewer read, so the comment lands on the line it was
// written about however the PR moves on: GitHub's head commit, or GitLab's
// diff refs, which name that version of the MR's diff.
async function pinned(cx: Caller, f: Repo, number: number): Promise<Record<string, unknown>> {
  if (f.kind === 'github') return { sha: await headNow(cx, f, number) }
  const refs = rec(rec(await api(call(cx), f, `${proj(f)}/merge_requests/${number}`)).diff_refs)
  const keys = ['base_sha', 'start_sha', 'head_sha'] as const
  if (!keys.every(k => refs[k])) throw new ProposeError(422, 'forge-failed', 'GitLab gave no diff refs for the MR; try again once its diff is ready')
  return { sha: refs.head_sha, refs: Object.fromEntries(keys.map(k => [k, refs[k]])) }
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

// [old, new] for a line the change kept, from one file's unified diff; null
// for one it added or removed, or one outside it.
export function keptLine(diff: string, line: number, side: Side): [number, number] | null {
  let old = 0
  let now = 0
  for (const text of lines(diff)) {
    const m = HUNK.exec(text)
    if (m) {
      old = Number(m[1])
      now = Number(m[2])
      continue
    }
    if (!(old || now) || text.startsWith('\\')) continue
    if (text.startsWith('+')) now += 1
    else if (text.startsWith('-')) old += 1
    else {
      if ((side === 'RIGHT' ? now : old) === line) return [old, now]
      old += 1
      now += 1
    }
  }
  return null
}

// A diff line as the review shows it around a comment: its numbers in the
// old and new file (null on the side it isn't), what the change did to it,
// and whether it's the comment's own line.
export type ContextLine = { old: number | null; new: number | null; kind: 'add' | 'del' | ''; text: string; at?: true }

const CONTEXT = 3
const MOST_TEXT = 400

// The comment's line and up to `n` lines either side of it, from one file's
// unified diff, within its hunk; null for a line the diff doesn't hold.
export function excerpt(diff: string, line: number, side: Side, n = CONTEXT): ContextLine[] | null {
  const hunks: ContextLine[][] = []
  let old = 0
  let now = 0
  for (const text of lines(diff)) {
    const m = HUNK.exec(text)
    if (m) {
      old = Number(m[1])
      now = Number(m[2])
      hunks.push([])
      continue
    }
    const hunk = hunks.at(-1)
    if (!hunk || text.startsWith('\\')) continue
    const body = Array.from(text.slice(1)).slice(0, MOST_TEXT).join('')
    if (text.startsWith('+')) hunk.push({ old: null, new: now++, kind: 'add', text: body })
    else if (text.startsWith('-')) hunk.push({ old: old++, new: null, kind: 'del', text: body })
    else hunk.push({ old: old++, new: now++, kind: '', text: body })
  }
  for (const hunk of hunks) {
    const i = hunk.findIndex(l => (side === 'RIGHT' ? l.new : l.old) === line)
    if (i < 0) continue
    return hunk.slice(Math.max(0, i - n), i + n + 1).map((l, j) => (j === Math.min(i, n) ? { ...l, at: true } : l))
  }
  return null
}

// The lines around the comment on GitHub, from the PR's files' patches;
// nothing when they can't be read or the line isn't in them.
async function githubContext(cx: Caller, f: Repo, number: number, path: string, line: number, side: Side): Promise<Record<string, unknown>> {
  for (let page = 1; page <= 30; page++) {
    let files: unknown
    try {
      files = await api(call(cx), f, `repos/${f.project}/pulls/${number}/files?per_page=100&page=${page}`)
    } catch (err) {
      if (!(err instanceof ApiError || err instanceof AuthError)) throw err
      log.warn('pr files not read', { url: `repos/${f.project}/pulls/${number}`, err })
      return {}
    }
    if (!Array.isArray(files)) return {}
    for (const file of files) {
      if (!isRecord(file) || file.filename !== path) continue
      const around = excerpt(file.patch ? String(file.patch) : '', line, side)
      return around ? { around } : {}
    }
    if (files.length < 100) return {}
  }
  return {}
}

// Where GitLab places the comment in the MR's diff: the file's old and new
// paths (a renamed file's differ), and both lines for one the change kept,
// without which GitLab refuses it ("line_code can't be blank"), and the
// lines around it for the review. Nothing more when the file or line isn't
// in the diff: the post says why.
async function gitlabPlace(cx: Caller, f: Repo, number: number, path: string, line: number, side: Side): Promise<Record<string, unknown>> {
  for (let page = 1; page <= 10; page++) {
    let files: unknown
    try {
      files = await api(call(cx), f, `${proj(f)}/merge_requests/${number}/diffs?per_page=100&page=${page}`)
    } catch (err) {
      // A GitLab before 15.7 has no /diffs, or it failed this once: the
      // comment goes as it would have, on the line alone.
      if (!(err instanceof ApiError || err instanceof AuthError)) throw err
      log.warn('mr diff not read', { url: `${proj(f)}/merge_requests/${number}`, err })
      return {}
    }
    if (!Array.isArray(files)) return {}
    for (const file of files) {
      if (!isRecord(file) || (side === 'RIGHT' ? file.new_path : file.old_path) !== path) continue
      const diff = file.diff ? String(file.diff) : ''
      const kept = keptLine(diff, line, side)
      const around = excerpt(diff, line, side)
      return { old_path: file.old_path || path, new_path: file.new_path || path, ...(kept ? { lines: kept } : {}), ...(around ? { around } : {}) }
    }
    if (files.length < 100) return {}
  }
  return {}
}

async function buildComment(req: Record<string, unknown>, _who: Who, cx: ProposeCx) {
  const url = prUrlOf(req)
  const { path, line, body, context } = req
  if (typeof path !== 'string' || !path || line === undefined || line === null || typeof body !== 'string' || !body)
    throw invalid('A comment needs path, line and body', typeof path !== 'string' || !path ? 'path' : typeof body !== 'string' || !body ? 'body' : 'line')
  if (typeof line !== 'number' || !Number.isInteger(line) || line < 1) throw invalid('line is a line number in the file, from 1', 'line')
  if (context !== undefined && context !== null && typeof context !== 'string') throw invalid('context must be text', 'context')
  const sideIn = req.side ?? 'new'
  if (sideIn !== 'new' && sideIn !== 'old') throw invalid('side is new (the new file, the default) or old (the old one)', 'side')
  const side: Side = sideIn === 'new' ? 'RIGHT' : 'LEFT'
  const pr = prInfo(url)
  const { repo: f, number } = parseUrl(url)
  const comment: Record<string, unknown> = { path, line, side, ...(await pinned(cx, f, number)) }
  Object.assign(comment, f.kind === 'github' ? await githubContext(cx, f, number, path, line, side) : await gitlabPlace(cx, f, number, path, line, side))
  // Two different comments on one line are two proposals; the same one
  // proposed again replaces the first.
  const digest = createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 12)
  // The context is the user's alone: it isn't part of the key, so the same
  // comment proposed again with new context still replaces the first.
  const head = headed({ subject: subjectOf(await prBranch(cx, url), pr), action: 'Comment', detail: `${path}:${line}` })
  return { kind: 'comment', ...head, key: `comment:${side}:${path}:${line}:${digest}`, pr, comment, body, ...(context ? { context } : {}), where: `${pr.repo} ${pr.ref}` }
}

// One review comment on one line of the PR's diff, as the user.
async function runComment(p: Stored, cx: Sender): Promise<Ran> {
  const { repo: f, number } = forgeOf(p)
  const c = rec(p.comment)
  const body = str(p.body)
  if (f.kind === 'github') {
    await send(cx, f, `repos/${f.project}/pulls/${number}/comments`, 'POST', { body, commit_id: c.sha, path: c.path, side: c.side }, { line: c.line })
  } else {
    const refs = rec(c.refs)
    if (!refs.head_sha) throw new Error("The proposal names no version of the MR's diff; propose the comment again")
    const line = c.side === 'RIGHT' ? 'new_line' : 'old_line'
    const kept = Array.isArray(c.lines) && c.lines.length ? c.lines : null
    const position = {
      position_type: 'text',
      base_sha: refs.base_sha,
      start_sha: refs.start_sha,
      head_sha: refs.head_sha,
      new_path: c.new_path || c.path,
      old_path: c.old_path || c.path,
      ...(kept ? { old_line: kept[0], new_line: kept[1] } : { [line]: c.line }),
    }
    await sendJson(cx, f, `${proj(f)}/merge_requests/${number}/discussions`, { body, position })
  }
  return { message: `Posted the comment on ${str(c.path)}:${String(c.line)}` }
}

// The comment's line in the PR's or MR's diff on the web, or null for a
// proposal that names no PR. GitHub anchors a line as diff-<sha256 of the
// path>R<line> (L on the old side). GitLab anchors a file by the sha1 of its
// path, and a kept line as <that>_<old>_<new>; an added or removed line's
// anchor isn't derivable here, so the link goes to its file.
export function commentLink(p: { pr?: { url?: unknown } | null; comment?: unknown }): string | null {
  const parsed = parsePrUrl(String(p.pr?.url ?? ''))
  const c = rec(p.comment)
  if (!parsed || typeof c.path !== 'string') return null
  const { repo: f, number } = parsed
  const path = String(c.new_path || c.path)
  if (f.kind === 'github') {
    const hash = createHash('sha256').update(path, 'utf8').digest('hex')
    return `https://${f.host}/${f.project}/pull/${number}/files#diff-${hash}${c.side === 'LEFT' ? 'L' : 'R'}${String(c.line)}`
  }
  const hash = createHash('sha1').update(path, 'utf8').digest('hex')
  const kept = Array.isArray(c.lines) && c.lines.length === 2 ? `_${c.lines[0]}_${c.lines[1]}` : ''
  return `https://${f.host}/${f.project}/-/merge_requests/${number}/diffs#${hash}${kept}`
}

export const comment: Kind = {
  kinds: ['comment'],
  isEditable: true,
  build: (req, who, cx) => proposing(typeof req.prUrl === 'string' ? req.prUrl : '', () => buildComment(req, who, cx)),
  run: (p, cx) => running(p, () => runComment(p, cx)),
}

export function buildGeneral(req: Record<string, unknown>) {
  const url = prUrlOf(req)
  const { body, context } = req
  if (typeof body !== 'string' || !body.trim()) throw invalid('A general comment needs a body', 'body')
  if (context !== undefined && context !== null && typeof context !== 'string') throw invalid('context must be text', 'context')
  const pr = prInfo(url)
  const digest = createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 12)
  const what = pr.forge === 'gitlab' ? 'MR' : 'PR'
  return { kind: 'general', title: `Comment on the ${what}`, key: `general:${digest}`, pr, body, ...(context ? { context } : {}), where: `${pr.repo} ${pr.ref}` }
}

// One comment on the PR's conversation (GitHub) or the MR's (GitLab), as
// the user.
async function runGeneral(p: Stored, cx: Sender): Promise<Ran> {
  const { repo: f, number } = forgeOf(p)
  const body = str(p.body)
  if (f.kind === 'github') await send(cx, f, `repos/${f.project}/issues/${number}/comments`, 'POST', { body })
  else await send(cx, f, `${proj(f)}/merge_requests/${number}/notes`, 'POST', { body })
  return { message: `Posted the comment on ${f.project}${f.kind === 'github' ? '#' : '!'}${number}` }
}

export const general: Kind = {
  kinds: ['general'],
  isEditable: true,
  build: async req => proposing(typeof req.prUrl === 'string' ? req.prUrl : '', async () => buildGeneral(req)),
  run: (p, cx) => running(p, () => runGeneral(p, cx)),
}
