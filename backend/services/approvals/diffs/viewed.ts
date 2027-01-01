import { createHash } from 'node:crypto'
import { lstat, readFile, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { type Known, idsOf } from '../../../agents/owner.ts'
import { isRecord } from '../../../core/json.ts'
import { errCode, logger, warnOnce } from '../../../core/log.ts'
import { stateFolder } from '../../../core/state-file.ts'
import type { Git } from './diff.ts'

const log = logger('dominusd')

export type Viewed = Record<string, string>

export type Marker = string | Known

const ownId = (of: Marker): string => (typeof of === 'string' ? of : of.id)

export function savedName(dir: string, of: Marker, kind = ''): string {
  const names = (typeof of === 'string' ? [of] : idsOf(of).toReversed()).map(id => `${id}${kind}.json`)
  if (names.length === 1) return names[0]
  const folder = stateFolder(dir)
  const isThere = (name: string): boolean => {
    const r = folder.read(name)
    return r.found || !r.missing
  }
  return names.find(isThere) ?? names[0]
}

export function viewedOf(dir: string, of: Marker, kind = ''): Viewed {
  const marks: Viewed = Object.create(null)
  const name = savedName(dir, of, kind)
  const r = stateFolder(dir).read(name)
  if (!r.found && !r.missing) warnOnce(log, 'viewed marks unreadable', r.err, { path: join(dir, name) })
  if (r.found && isRecord(r.value)) for (const [path, sig] of Object.entries(r.value)) if (typeof sig === 'string') marks[path] = sig
  return marks
}

export function viewedAt(dir: string, of: Marker): number {
  const name = savedName(dir, of)
  try {
    return stateFolder(dir).at(name) ?? 0
  } catch (err) {
    warnOnce(log, 'viewed marks unreadable', err, { path: join(dir, name) })
    return 0
  }
}

export function markAllViewed(dir: string, of: Marker, sigs: ReadonlyMap<string, string | null>, kind = ''): void {
  const marks = viewedOf(dir, of, kind)
  for (const [path, sig] of sigs) {
    if (sig === null) delete marks[path]
    else marks[path] = sig
  }
  stateFolder(dir).write(`${ownId(of)}${kind}.json`, marks)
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
