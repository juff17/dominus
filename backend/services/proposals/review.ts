// review's kind: a comment the reviewer drafts on someone else's PR, posted
// on its line only once the user approves it, edited or as it is.

import { createHash } from 'node:crypto'

import { isRecord, rec, str } from '../../core/json.ts'
import { ApiError, AuthError, type Repo, api } from '../../core/forge.ts'
import { type Caller, type Sender, call, forgeOf, headNow, lines, log, parseUrl, prInfo, prUrlOf, proj, proposing, running, send } from './forge.ts'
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

// Where GitLab places the comment in the MR's diff: the file's old and new
// paths (a renamed file's differ), and both lines for one the change kept,
// without which GitLab refuses it ("line_code can't be blank"). Nothing more
// when the file or line isn't in the diff: the post says why.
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
      const kept = keptLine(file.diff ? String(file.diff) : '', line, side)
      return { old_path: file.old_path || path, new_path: file.new_path || path, ...(kept ? { lines: kept } : {}) }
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
  if (f.kind !== 'github') Object.assign(comment, await gitlabPlace(cx, f, number, path, line, side))
  // Two different comments on one line are two proposals; the same one
  // proposed again replaces the first.
  const digest = createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 12)
  // The context is the user's alone: it isn't part of the key, so the same
  // comment proposed again with new context still replaces the first.
  return { kind: 'comment', title: `Comment on ${path}:${line}`, key: `comment:${side}:${path}:${line}:${digest}`, pr, comment, body, ...(context ? { context } : {}), where: `${pr.repo} ${pr.ref}` }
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
    await send(
      cx,
      f,
      `${proj(f)}/merge_requests/${number}/discussions`,
      'POST',
      {
        body,
        'position[position_type]': 'text',
        'position[base_sha]': refs.base_sha,
        'position[start_sha]': refs.start_sha,
        'position[head_sha]': refs.head_sha,
        'position[new_path]': c.new_path || c.path,
        'position[old_path]': c.old_path || c.path,
      },
      kept ? { 'position[old_line]': kept[0], 'position[new_line]': kept[1] } : { [`position[${line}]`]: c.line },
    )
  }
  return { message: `Posted the comment on ${str(c.path)}:${String(c.line)}` }
}

export const comment: Kind = {
  kinds: ['comment'],
  isEditable: true,
  build: (req, who, cx) => proposing(typeof req.prUrl === 'string' ? req.prUrl : '', () => buildComment(req, who, cx)),
  run: (p, cx) => running(p, () => runComment(p, cx)),
}
