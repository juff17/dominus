import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeAtomic } from '../core/json.ts'
import { Level, errCode, logger, warnOnce } from '../core/log.ts'
import type { Git } from './diff.ts'
import { type Viewed, markAllViewed, sigOf, viewedOf } from './viewed.ts'

const log = logger('dominusd')

const FlagKind = { Auth: 'auth', Data: 'data', Contract: 'contract', Concurrency: 'concurrency', Errors: 'errors', Rule: 'rule', Unsure: 'unsure', Conflict: 'conflict', Other: 'other' } as const
type FlagKind = (typeof FlagKind)[keyof typeof FlagKind]
const KINDS: readonly FlagKind[] = Object.values(FlagKind)

type Flag = { path: string; start?: number; end?: number; kind: FlagKind; why: string; text?: string }
type Apart = { path: string; start?: number; end?: number; why: string }
export type Check = { at: number; files: Record<string, string>; flags: Flag[]; apart: Apart[] }

type ShownFlag = { id: string; start: number | null; end: number | null; kind: FlagKind; why: string; isStale: boolean; isReviewed: boolean }
type ShownApart = { start: number | null; end: number | null; why: string }
export type FileReview = { isChecked: boolean; flags: ShownFlag[]; apart: ShownApart[] }
export type Review = { checkedAt: number | null }

const MAX_SPAN = 400
const MAX_WHY = 300
const MAX_ITEMS = 200

const fileOf = (dir: string, id: string): string => join(dir, `${id}.json`)

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isLine = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1

function flagOf(v: unknown): Flag | null {
  if (!isObj(v) || typeof v.path !== 'string' || typeof v.why !== 'string' || !KINDS.includes(v.kind as FlagKind)) return null
  const lines = isLine(v.start) && isLine(v.end) ? { start: v.start, end: v.end } : {}
  return { path: v.path, ...lines, kind: v.kind as FlagKind, why: v.why, ...(typeof v.text === 'string' ? { text: v.text } : {}) }
}

function apartOf(v: unknown): Apart | null {
  if (!isObj(v) || typeof v.path !== 'string' || typeof v.why !== 'string') return null
  return { path: v.path, ...(isLine(v.start) && isLine(v.end) ? { start: v.start, end: v.end } : {}), why: v.why }
}

export function checkOf(dir: string, id: string): Check | null {
  try {
    const v: unknown = JSON.parse(readFileSync(fileOf(dir, id), 'utf8'))
    if (!isObj(v) || typeof v.at !== 'number' || !isObj(v.files)) return null
    const files: Record<string, string> = Object.create(null)
    for (const [path, sig] of Object.entries(v.files)) if (typeof sig === 'string') files[path] = sig
    const flags = (Array.isArray(v.flags) ? v.flags : []).map(flagOf).filter((f): f is Flag => f !== null)
    const apart = (Array.isArray(v.apart) ? v.apart : []).map(apartOf).filter((a): a is Apart => a !== null)
    return { at: v.at, files, flags, apart }
  } catch (err) {
    if (errCode(err) !== 'ENOENT') warnOnce(log, 'review flags unreadable', err, { path: fileOf(dir, id) })
    return null
  }
}

export const saveCheck = (dir: string, id: string, check: Check): void => writeAtomic(fileOf(dir, id), `${JSON.stringify(check)}\n`)

export type Lines = (path: string) => Promise<string[] | null>

const linesIn = (text: string): string[] => {
  const lines = text.split('\n')
  if (text.endsWith('\n')) lines.pop()
  return lines
}

export function worktreeLines(root: string): Lines {
  return async path => {
    try {
      return linesIn(await readFile(join(root, path), 'utf8'))
    } catch (err) {
      if (errCode(err) === 'ENOENT' || errCode(err) === 'ENOTDIR' || errCode(err) === 'EISDIR') return null
      throw err
    }
  }
}

const textOf = (lines: readonly string[], start: number, end: number): string => lines.slice(start - 1, end).join('\n')

type Ranged = { path: string; start?: unknown; end?: unknown; why?: unknown }

export type Taken = { flags: Flag[]; apart: Apart[]; ignored: string[] }

export async function takeCheck(input: { flags?: unknown; apart?: unknown }, paths: ReadonlySet<string>, lines: Lines): Promise<Taken> {
  const ignored: string[] = []
  const cache = new Map<string, Promise<string[] | null>>()
  const read = (p: string) => {
    let got = cache.get(p)
    if (!got) cache.set(p, (got = lines(p)))
    return got
  }
  const list = (v: unknown, name: string): unknown[] => {
    if (v === undefined || v === null) return []
    if (!Array.isArray(v)) {
      ignored.push(`${name}: not a list`)
      return []
    }
    if (v.length > MAX_ITEMS) ignored.push(`${name}: only the first ${MAX_ITEMS} are kept`)
    return v.slice(0, MAX_ITEMS)
  }
  const range = async (o: Ranged, at: string): Promise<{ start?: number; end?: number; text?: string } | null> => {
    if (typeof o.path !== 'string' || !paths.has(o.path)) {
      ignored.push(`${at}: ${typeof o.path === 'string' ? `${o.path} isn't in your diff` : 'path is missing'}`)
      return null
    }
    if (typeof o.why !== 'string' || !o.why.trim()) {
      ignored.push(`${at}: why is missing`)
      return null
    }
    if (o.start === undefined && o.end === undefined) return {}
    const start = o.start
    const end = o.end ?? o.start
    if (!isLine(start) || !isLine(end) || end < start) {
      ignored.push(`${at}: start and end must be line numbers, end not before start`)
      return null
    }
    if (end - start + 1 > MAX_SPAN) {
      ignored.push(`${at}: more than ${MAX_SPAN} lines; flag the parts that need review`)
      return null
    }
    const have = await read(o.path)
    if (!have || end > have.length) {
      ignored.push(`${at}: ${o.path} has ${have ? `only ${have.length} lines` : 'no lines now'}`)
      return null
    }
    return { start, end, text: textOf(have, start, end) }
  }
  const flags: Flag[] = []
  for (const [i, v] of list(input.flags, 'flags').entries()) {
    const at = `flags[${i}]`
    if (!isObj(v)) {
      ignored.push(`${at}: not an object`)
      continue
    }
    if (!KINDS.includes(v.kind as FlagKind)) {
      ignored.push(`${at}: kind must be one of ${KINDS.join(', ')}`)
      continue
    }
    const r = await range(v as Ranged, at)
    if (r) flags.push({ path: String(v.path), ...r, kind: v.kind as FlagKind, why: String(v.why).trim().slice(0, MAX_WHY) })
  }
  const apart: Apart[] = []
  for (const [i, v] of list(input.apart, 'apart').entries()) {
    const at = `apart[${i}]`
    if (!isObj(v)) {
      ignored.push(`${at}: not an object`)
      continue
    }
    const r = await range(v as Ranged, at)
    if (r) apart.push({ path: String(v.path), ...(r.start ? { start: r.start, end: r.end } : {}), why: String(v.why).trim().slice(0, MAX_WHY) })
  }
  return { flags, apart, ignored }
}

export async function sigsOf(root: string, paths: Iterable<string>): Promise<Record<string, string>> {
  const out: Record<string, string> = Object.create(null)
  for (const p of paths) out[p] = await sigOf(root, p)
  return out
}

const contentSig = (data: string | Uint8Array): string => `file:${createHash('sha1').update(data).digest('hex')}`

function flagIds(check: Check): string[] {
  const seen = new Map<string, number>()
  return check.flags.map(f => {
    const of = createHash('sha1').update(JSON.stringify([f.path, f.kind, f.why, f.text ?? check.files[f.path] ?? ''])).digest('hex')
    const n = seen.get(of) ?? 0
    seen.set(of, n + 1)
    return `${of}:${n}`
  })
}

const marksOf = (id: string): string => `${id}.flags`

export const reviewedFlags = (dir: string, id: string): Viewed => viewedOf(dir, marksOf(id))

export function markFlag(dir: string, id: string, check: Check | null, flag: string, isReviewed: boolean): boolean {
  const ids = new Set(check ? flagIds(check) : [])
  if (!ids.has(flag)) return false
  const marks = new Map<string, string | null>()
  for (const old of Object.keys(reviewedFlags(dir, id))) if (!ids.has(old)) marks.set(old, null)
  marks.set(flag, isReviewed ? 'reviewed' : null)
  markAllViewed(dir, marksOf(id), marks)
  return true
}

export async function reviewOf(check: Check | null, files: readonly { path: string }[], sig: (path: string) => Promise<string>, lines: Lines, reviewed: Viewed = {}): Promise<{ review: Review; files: Map<string, FileReview> }> {
  const out = new Map<string, FileReview>()
  if (!check) {
    for (const f of files) out.set(f.path, { isChecked: false, flags: [], apart: [] })
    return { review: { checkedAt: null }, files: out }
  }
  const ids = flagIds(check)
  for (const f of files) {
    const was = check.files[f.path]
    const now = was === undefined ? null : await sig(f.path)
    const isSame = was !== undefined && was === now
    const flags: ShownFlag[] = []
    for (const [i, fl] of check.flags.entries()) {
      if (fl.path !== f.path) continue
      let isStale = !isSame
      if (!isSame && fl.start && fl.end && fl.text !== undefined) {
        const have = await lines(f.path)
        isStale = !have || textOf(have, fl.start, fl.end) !== fl.text
      }
      flags.push({ id: ids[i], start: fl.start ?? null, end: fl.end ?? null, kind: fl.kind, why: fl.why, isStale, isReviewed: !isStale && Object.hasOwn(reviewed, ids[i]) })
    }
    flags.sort((a, b) => (a.start ?? 0) - (b.start ?? 0))
    const apart = check.apart.filter(a => a.path === f.path).map(a => ({ start: a.start ?? null, end: a.end ?? null, why: a.why }))
    out.set(f.path, { isChecked: isSame, flags, apart: isSame || apart.every(a => a.start === null) ? apart : [] })
  }
  return { review: { checkedAt: check.at }, files: out }
}

export function headReader(git: Git, root: string, head: string): { sig: (path: string) => Promise<string>; lines: Lines } {
  const blobs = new Map<string, Promise<string | null>>()
  const blob = (path: string) => {
    let got = blobs.get(path)
    if (!got)
      blobs.set(
        path,
        (got = Promise.resolve(git(root, ['show', `${head}:${path}`])).catch(err => {
          if (log.enabled(Level.Debug)) log.debug('head file unread', { path, head, err: err instanceof Error ? err.message : String(err) })
          return null
        })),
      )
    return got
  }
  return {
    sig: async path => {
      const text = await blob(path)
      return text === null ? 'gone' : contentSig(text)
    },
    lines: async path => {
      const text = await blob(path)
      return text === null ? null : linesIn(text)
    },
  }
}
