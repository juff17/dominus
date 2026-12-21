import { createHash } from 'node:crypto'

import { isRecord, rec, str } from '../../core/json.ts'
import { ApiError, AuthError, ForgeKind, type Repo, api, parsePrUrl } from '../../core/forge.ts'
import { prRef, prWord } from '../../core/pr-label.ts'
import { type Caller, type Sender, call, forgeOf, headNow, lines, log, parseUrl, prInfo, prUrlOf, proj, proposing, running, send, sendJson, uploadPicture } from './forge.ts'
import { headed, prBranch, subjectOf } from './headline.ts'
import { keepShots, lastPart, names, picture, placesOf } from './pictures.ts'
import type { Kind, ProposeCx, Ran, RunCx, Stored, Who } from './types.ts'
import { ProposeError } from './types.ts'

const invalid = (message: string, field = ''): ProposeError => new ProposeError(422, 'invalid', message, field)

const Side = { Right: 'RIGHT', Left: 'LEFT' } as const
type Side = (typeof Side)[keyof typeof Side]

async function pinned(cx: Caller, f: Repo, number: number): Promise<Record<string, unknown>> {
  if (f.kind === ForgeKind.Github) return { sha: await headNow(cx, f, number) }
  const refs = rec(rec(await api(call(cx), f, `${proj(f)}/merge_requests/${number}`)).diff_refs)
  const keys = ['base_sha', 'start_sha', 'head_sha'] as const
  if (!keys.every(k => refs[k])) throw new ProposeError(422, 'forge-failed', 'GitLab gave no diff refs for the MR; try again once its diff is ready')
  return { sha: refs.head_sha, refs: Object.fromEntries(keys.map(k => [k, refs[k]])) }
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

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
      if ((side === Side.Right ? now : old) === line) return [old, now]
      old += 1
      now += 1
    }
  }
  return null
}

const ContextLineKind = { Add: 'add', Del: 'del', None: '' } as const
type ContextLineKind = (typeof ContextLineKind)[keyof typeof ContextLineKind]
export type ContextLine = { old: number | null; new: number | null; kind: ContextLineKind; text: string; at?: true }

const CONTEXT = 3
const MOST_TEXT = 400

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
    if (text.startsWith('+')) hunk.push({ old: null, new: now++, kind: ContextLineKind.Add, text: body })
    else if (text.startsWith('-')) hunk.push({ old: old++, new: null, kind: ContextLineKind.Del, text: body })
    else hunk.push({ old: old++, new: now++, kind: ContextLineKind.None, text: body })
  }
  for (const hunk of hunks) {
    const i = hunk.findIndex(l => (side === Side.Right ? l.new : l.old) === line)
    if (i < 0) continue
    return hunk.slice(Math.max(0, i - n), i + n + 1).map((l, j) => (j === Math.min(i, n) ? { ...l, at: true } : l))
  }
  return null
}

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

async function gitlabPlace(cx: Caller, f: Repo, number: number, path: string, line: number, side: Side): Promise<Record<string, unknown>> {
  for (let page = 1; page <= 10; page++) {
    let files: unknown
    try {
      files = await api(call(cx), f, `${proj(f)}/merge_requests/${number}/diffs?per_page=100&page=${page}`)
    } catch (err) {
      if (!(err instanceof ApiError || err instanceof AuthError)) throw err
      log.warn('mr diff not read', { url: `${proj(f)}/merge_requests/${number}`, err })
      return {}
    }
    if (!Array.isArray(files)) return {}
    for (const file of files) {
      if (!isRecord(file) || (side === Side.Right ? file.new_path : file.old_path) !== path) continue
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
  const side: Side = sideIn === 'new' ? Side.Right : Side.Left
  const pr = prInfo(url)
  const { repo: f, number } = parseUrl(url)
  const comment: Record<string, unknown> = { path, line, side, ...(await pinned(cx, f, number)) }
  Object.assign(comment, f.kind === ForgeKind.Github ? await githubContext(cx, f, number, path, line, side) : await gitlabPlace(cx, f, number, path, line, side))
  const digest = createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 12)
  const head = headed({ subject: subjectOf(await prBranch(cx, url), pr), action: 'Comment', detail: `${path}:${line}` })
  return { kind: 'comment', ...head, key: `comment:${side}:${path}:${line}:${digest}`, pr, comment, body, ...(context ? { context } : {}), where: `${pr.repo} ${pr.ref}` }
}

async function runComment(p: Stored, cx: Sender): Promise<Ran> {
  const { repo: f, number } = forgeOf(p)
  const c = rec(p.comment)
  const body = str(p.body)
  if (f.kind === ForgeKind.Github) {
    await send(cx, f, `repos/${f.project}/pulls/${number}/comments`, 'POST', { body, commit_id: c.sha, path: c.path, side: c.side }, { line: c.line })
  } else {
    const refs = rec(c.refs)
    if (!refs.head_sha) throw new Error('The proposal names no version of the MR’s diff; propose the comment again')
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

export function commentLink(p: { pr?: { url?: unknown } | null; comment?: unknown }): string | null {
  const parsed = parsePrUrl(String(p.pr?.url ?? ''))
  const c = rec(p.comment)
  if (!parsed || typeof c.path !== 'string') return null
  const { repo: f, number } = parsed
  const path = String(c.new_path || c.path)
  if (f.kind === ForgeKind.Github) {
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

const IS_WEB = /^https?:\/\//
const IMAGE_OR_CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)|!\[([^\]]*)\]\(([^)]+)\)/g
const targetOf = (inside: string): string => inside.trim().replace(/\s+("[^"]*"|'[^']*')$/, '').replace(/^<|>$/g, '')

type Places = ReadonlyMap<string, string>
const placeOf = (places: Places, ref: string): string | undefined => places.get(ref) ?? places.get(lastPart(ref))

function deadPicture(body: string, places: Places, forge: string): string {
  for (const [, code, , inside] of body.matchAll(IMAGE_OR_CODE)) {
    const ref = targetOf(inside ?? '')
    if (code !== undefined || IS_WEB.test(ref) || placeOf(places, ref)) continue
    if (forge === ForgeKind.Gitlab && ref.startsWith('/uploads/')) continue
    return forge === ForgeKind.Github ? `GitHub can’t show ${ref}, a picture on this machine: take it out of the comment` : `${ref} isn’t one of the comment’s screenshots, or two share its name: name one by its file name or full path, or take it out`
  }
  return ''
}

function withUploads(body: string, places: Places, urls: ReadonlyMap<string, string>): string {
  const used = new Set<string>()
  const text = body.replace(IMAGE_OR_CODE, (all: string, code: string | undefined, caption: string, inside: string | undefined) => {
    const ref = targetOf(inside ?? '')
    const name = code === undefined && !IS_WEB.test(ref) ? placeOf(places, ref) : undefined
    if (!name) return all
    used.add(name)
    return `![${caption}](${urls.get(name)})`
  })
  const rest = [...urls].filter(([name]) => !used.has(name)).map(([name, url]) => `![${name}](${url})`)
  return [text, ...rest].join('\n\n')
}

export function buildGeneral(req: Record<string, unknown>, env: ProposeCx['env']) {
  const url = prUrlOf(req)
  const { body, context, images } = req
  if (typeof body !== 'string' || !body.trim()) throw invalid('A general comment needs a body', 'body')
  if (context !== undefined && context !== null && typeof context !== 'string') throw invalid('context must be text', 'context')
  const pr = prInfo(url)
  const given = Array.isArray(images) ? images.map(String) : []
  if (pr.forge === ForgeKind.Github && given.length) throw invalid('GitHub has no API for pictures in a comment, so it takes text only: propose it again without images', 'images')
  const dead = deadPicture(body, placesOf(names(given), given, []), pr.forge)
  if (dead) throw invalid(dead, 'body')
  const digest = createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 12)
  const shots = keepShots(images, env)
  return { kind: 'general', title: `Comment on the ${prWord(pr.forge)}`, key: `general:${digest}`, pr, body, ...(shots.images.length ? shots : {}), ...(context ? { context } : {}), where: `${pr.repo} ${pr.ref}` }
}

async function uploaded(p: Stored, cx: RunCx, f: Repo, body: string): Promise<string> {
  const images = Array.isArray(p.images) ? p.images.map(String) : []
  const sources = Array.isArray(p.image_sources) ? p.image_sources.map(String) : []
  const named = names(images)
  const places = placesOf(named, images, sources)
  const dead = deadPicture(body, places, f.kind)
  if (dead) throw new Error(dead)
  if (!images.length) return body
  const pictures = images.map(path => [path, picture(path, cx.env)] as const)
  const sent = rec(p.uploads)
  const urls = new Map<string, string>()
  for (const [path, data] of pictures) {
    const name = named.get(path) as string
    const isSent = typeof sent[name] === 'string'
    const url = isSent ? str(sent[name]) : await uploadPicture(cx, f, name, data)
    urls.set(name, url)
    p.uploads = { ...rec(p.uploads), [name]: url }
    if (!isSent) log.info('screenshot uploaded', { id: p.id, path, bytes: data.length })
  }
  return withUploads(body, places, urls)
}

async function runGeneral(p: Stored, cx: RunCx): Promise<Ran> {
  const { repo: f, number } = forgeOf(p)
  const body = await uploaded(p, cx, f, str(p.body))
  await send(cx, f, f.kind === ForgeKind.Github ? `repos/${f.project}/issues/${number}/comments` : `${proj(f)}/merge_requests/${number}/notes`, 'POST', { body })
  return { message: `Posted the comment on ${f.project}${prRef(f.kind, number)}` }
}

export const general: Kind = {
  kinds: ['general'],
  isEditable: true,
  build: async (req, _who, cx) => proposing(typeof req.prUrl === 'string' ? req.prUrl : '', async () => buildGeneral(req, cx.env)),
  run: (p, cx) => running(p, () => runGeneral(p, cx)),
}
