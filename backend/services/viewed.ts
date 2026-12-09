import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { lstat, readFile, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { writeAtomic } from '../core/json.ts'
import { errCode, logger, warnOnce } from '../core/log.ts'
import type { Git } from './diff.ts'

const log = logger('dominusd')

export type Viewed = Record<string, string>

const fileOf = (dir: string, id: string): string => join(dir, `${id}.json`)

export function viewedOf(dir: string, id: string): Viewed {
  try {
    const v: unknown = JSON.parse(readFileSync(fileOf(dir, id), 'utf8'))
    const marks: Viewed = Object.create(null)
    if (!v || typeof v !== 'object' || Array.isArray(v)) return marks
    for (const [path, sig] of Object.entries(v)) if (typeof sig === 'string') marks[path] = sig
    return marks
  } catch (err) {
    if (errCode(err) !== 'ENOENT') warnOnce(log, 'viewed marks unreadable', err, { path: fileOf(dir, id) })
    return Object.create(null)
  }
}

export function viewedAt(dir: string, id: string): number {
  try {
    return statSync(fileOf(dir, id)).mtimeMs
  } catch (err) {
    if (errCode(err) !== 'ENOENT') warnOnce(log, 'viewed marks unreadable', err, { path: fileOf(dir, id) })
    return 0
  }
}

export function markViewed(dir: string, id: string, path: string, sig: string | null): void {
  markAllViewed(dir, id, new Map([[path, sig]]))
}

export function markAllViewed(dir: string, id: string, sigs: ReadonlyMap<string, string | null>): void {
  const marks = viewedOf(dir, id)
  for (const [path, sig] of sigs) {
    if (sig === null) delete marks[path]
    else marks[path] = sig
  }
  writeAtomic(fileOf(dir, id), `${JSON.stringify(marks)}\n`)
}

const MAX_HASHED = 8 * 1024 * 1024

type Hashed = { size: number; mtimeMs: number; sig: string }
const hashed = new Map<string, Hashed>()
const MAX_KEPT = 5000

const sha = (data: string | Uint8Array): string => createHash('sha1').update(data).digest('hex')

export async function sigOf(root: string, path: string): Promise<string> {
  const full = join(root, path)
  let st: Awaited<ReturnType<typeof lstat>>
  try {
    st = await lstat(full)
  } catch (err) {
    hashed.delete(full)
    if (errCode(err) === 'ENOENT' || errCode(err) === 'ENOTDIR') return 'gone'
    throw err
  }
  const was = hashed.get(full)
  if (was && was.size === st.size && was.mtimeMs === st.mtimeMs) return was.sig
  const sig = st.isSymbolicLink()
    ? `link:${sha(await readlink(full))}`
    : !st.isFile()
      ? 'other'
      : st.size > MAX_HASHED
        ? `big:${st.size}:${st.mtimeMs}`
        : `file:${sha(await readFile(full))}`
  if (hashed.size >= MAX_KEPT) hashed.clear()
  hashed.set(full, { size: st.size, mtimeMs: st.mtimeMs, sig })
  return sig
}

export async function headSigs(git: Git, worktree: string, head: string, files: readonly { path: string; status: string }[]): Promise<Map<string, string>> {
  const root = (await git(worktree, ['rev-parse', '--show-toplevel'])).trim()
  const moved = new Set((await git(root, ['diff', '--name-only', '--no-renames', '-z', '--end-of-options', head, '--'])).split('\0').filter(Boolean))
  const sigs = new Map<string, string>()
  for (const f of files) {
    if (moved.has(f.path)) continue
    const sig = await sigOf(root, f.path)
    if ((f.status === 'D') === (sig === 'gone')) sigs.set(f.path, sig)
  }
  return sigs
}
