import { createHash } from 'node:crypto'
import { lstat, open, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { LIST_FILTERS, withoutRepoFilters } from '../../../core/git.ts'
import { type Keeper, keeper } from '../../../core/keeper.ts'
import { Level, errorMessage, logger } from '../../../core/log.ts'
import { type DiffFile, type Git, PATCH, type Patch, WHOLE_FILE, isGitFailure, parseNameStatus, parseNumstat, partOf, readPatch } from './diff.ts'
import { sigOf } from './viewed.ts'

const log = logger('dominusd')

export type Base = 'work' | 'branch' | (string & {})
type Commit = { sha: string; subject: string; at: number }
export type Changes = {
  root: string
  branch: string | null
  main: string | null
  base: Base
  files: (DiffFile & { rev: string })[]
  counts: { work: number; branch: number | null }
  commits: Commit[]
}
export type FileDiff = { path: string; diff: string; isCut: boolean; rev: string | null }
export type ChangeOptions = { base?: Base; space?: boolean }

const END = '--end-of-options'
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const CUT = 1 << 20
const MAX_UNTRACKED = 1000
const MAX_READ = 2 * 1024 * 1024
const COMMITS = 30

export const isCommit = (s: string): boolean => /^[0-9a-f]{4,64}$/i.test(s)

export const ChangesErrorType = { NotARepo: 'not-a-repo', NoMain: 'no-main', GitFailed: 'git-failed' } as const
export type ChangesErrorType = (typeof ChangesErrorType)[keyof typeof ChangesErrorType]
export class ChangesError extends Error {
  type: ChangesErrorType
  constructor(type: ChangesError['type'], message: string) {
    super(message)
    this.type = type
  }
}

const maybe = async (git: Git, cwd: string, args: string[]): Promise<string | null> => {
  try {
    return (await git(cwd, args)).trim() || null
  } catch (err) {
    if (isGitFailure(err) && err.exit === 1 && !err.stderr.trim()) return null
    throw err
  }
}

async function guarded(git: Git, root: string): Promise<Git> {
  let listed = ''
  try {
    listed = await git(root, LIST_FILTERS)
  } catch (err) {
    if (!(isGitFailure(err) && err.exit === 1)) throw err
  }
  const pre = ['-c', 'core.hooksPath=/dev/null', ...withoutRepoFilters(listed)]
  return (cwd, args) => git(cwd, [...pre, ...args])
}

async function mainOf(git: Git, root: string): Promise<string | null> {
  const remote = await maybe(git, root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
  const names = remote?.startsWith('origin/') ? [remote.slice('origin/'.length)] : ['main', 'master']
  for (const name of names) if (await maybe(git, root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])) return name
  return remote
}

type Where = { root: string; head: string | null; branch: string | null; main: string | null; fork: string | null; git: Git }
async function whereOf(plain: Git, cwd: string): Promise<Where> {
  let root = ''
  try {
    root = (await plain(cwd, ['rev-parse', '--show-toplevel'])).trim()
  } catch (err) {
    if (isGitFailure(err) && /not a git repository \(or any/i.test(err.message)) throw new ChangesError(ChangesErrorType.NotARepo, `${cwd} isn’t in a git repository`)
    throw err
  }
  const git = await guarded(plain, root)
  const [head, name, base] = await Promise.all([maybe(git, root, ['rev-parse', '--verify', '--quiet', 'HEAD']), maybe(git, root, ['symbolic-ref', '--quiet', '--short', 'HEAD']), mainOf(git, root)])
  const main = head ? base : null
  const onMain = main !== null && (name === main || `origin/${name}` === main)
  const found = main && !onMain ? await forkOf(git, root, main) : null
  return { root, head, branch: name, main: found?.ref ?? null, fork: found?.fork ?? null, git }
}

async function forkOf(git: Git, root: string, main: string): Promise<{ ref: string; fork: string } | null> {
  const remote = main.startsWith('origin/') ? main : `origin/${main}`
  const refs = remote === main || !(await maybe(git, root, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}`])) ? [main] : [main, remote]
  let best: { ref: string; fork: string; ahead: number } | null = null
  for (const ref of refs) {
    const fork = await maybe(git, root, ['merge-base', END, ref, 'HEAD'])
    if (!fork) continue
    const ahead = Number(await git(root, ['rev-list', '--count', END, `${fork}..HEAD`]))
    if (!best || ahead < best.ahead) best = { ref, fork, ahead }
  }
  return best && { ref: best.ref, fork: best.fork }
}

async function rangeOf(w: Where, base: Base): Promise<{ from: string; to: string }> {
  const { git } = w
  if (base === 'work') return { from: w.head ?? EMPTY_TREE, to: '' }
  if (base === 'branch') {
    if (!w.fork) throw new ChangesError(ChangesErrorType.NoMain, w.head ? 'There is no main or master branch to compare this branch with' : 'There are no commits yet')
    return { from: w.fork, to: '' }
  }
  const sha = await maybe(git, w.root, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])
  if (!sha) throw new ChangesError(ChangesErrorType.GitFailed, `There’s no commit ${base}`)
  return { from: (await maybe(git, w.root, ['rev-parse', '--verify', '--quiet', `${sha}^`])) ?? EMPTY_TREE, to: sha }
}

const diffArgs = (what: string[], from: string, to: string, space: boolean): string[] => ['diff', '--no-textconv', '-M', '-z', ...what, ...(space ? ['-w'] : []), END, from, ...(to ? [to] : [])]

async function untracked(w: Where): Promise<string[]> {
  const out = await w.git(w.root, ['ls-files', '--others', '--exclude-standard', '-z'])
  const paths = out.split('\0').filter(Boolean).slice(0, MAX_UNTRACKED)
  const empty = (await eachLimited(paths, async p => ((await isEmpty(join(w.root, p))) ? `${p}/` : ''))).filter(Boolean)
  if (!empty.length) return paths
  const asFolders = await ignoredOf(w, empty)
  return paths.filter(p => !asFolders.has(`${p}/`))
}

async function isEmpty(full: string): Promise<boolean> {
  try {
    const st = await lstat(full)
    return st.size === 0 && (st.isFile() || st.isCharacterDevice())
  } catch (err) {
    if (log.enabled(Level.Debug)) log.debug('untracked file unread', { path: full, err: errorMessage(err) })
    return false
  }
}

async function ignoredOf(w: Where, paths: string[]): Promise<Set<string>> {
  try {
    return new Set((await w.git(w.root, ['-c', 'core.quotePath=false', 'check-ignore', '--no-index', '--', ...paths])).split('\n').filter(Boolean))
  } catch (err) {
    if (isGitFailure(err) && err.exit === 1) return new Set()
    throw err
  }
}

async function untrackedText(full: string): Promise<{ text: string; binary: boolean; isCut: boolean }> {
  const st = await lstat(full)
  if (st.isSymbolicLink()) return { text: await readlink(full), binary: false, isCut: false }
  if (!st.isFile()) return { text: '', binary: true, isCut: false }
  const fh = await open(full, 'r')
  try {
    const size = Math.min(st.size, MAX_READ)
    const buf = Buffer.alloc(size)
    const { bytesRead } = await fh.read(buf, 0, size, 0)
    const data = buf.subarray(0, bytesRead)
    if (data.includes(0)) return { text: '', binary: true, isCut: false }
    return { text: data.toString('utf8'), binary: false, isCut: st.size > MAX_READ }
  } finally {
    await fh.close()
  }
}

const lineCount = (text: string): number => (text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0)

const CHUNK = 64 * 1024
async function countFile(full: string, size: number, isLink: boolean): Promise<{ add: number; binary: boolean }> {
  if (isLink) return { add: 1, binary: false }
  if (size > MAX_READ) return { add: 0, binary: true }
  const fh = await open(full, 'r')
  try {
    const buf = Buffer.alloc(CHUNK)
    let lines = 0
    let read = 0
    let last = 10
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, CHUNK, read)
      if (!bytesRead) break
      const part = buf.subarray(0, bytesRead)
      if (read < 8192 && part.subarray(0, 8192 - read).includes(0)) return { add: 0, binary: true }
      for (const byte of part) if (byte === 10) lines++
      last = part[bytesRead - 1]
      read += bytesRead
    }
    return { add: lines + (read && last !== 10 ? 1 : 0), binary: false }
  } finally {
    await fh.close()
  }
}

type Counted = { size: number; mtimeMs: number; add: number; binary: boolean }
const counted = new Map<string, Counted>()
const MAX_COUNTED = 5000

async function countUntracked(root: string, path: string): Promise<{ add: number; binary: boolean }> {
  const full = join(root, path)
  try {
    const st = await lstat(full)
    const was = counted.get(full)
    if (was && was.size === st.size && was.mtimeMs === st.mtimeMs) return { add: was.add, binary: was.binary }
    const c = st.isFile() || st.isSymbolicLink() ? await countFile(full, st.size, st.isSymbolicLink()) : { add: 0, binary: true }
    if (counted.size >= MAX_COUNTED) counted.clear()
    counted.set(full, { size: st.size, mtimeMs: st.mtimeMs, ...c })
    return c
  } catch (err) {
    counted.delete(full)
    if (log.enabled(Level.Debug)) log.debug('line count unread', { path: full, err: errorMessage(err) })
    return { add: 0, binary: false }
  }
}

const AT_ONCE = 8
async function eachLimited<T, R>(items: readonly T[], f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await f(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, worker))
  return out
}

const asNew = (path: string, counts: { add: number; binary: boolean }): DiffFile => ({ path, status: 'A', untracked: true, add: counts.add, del: 0, binary: counts.binary })

async function filesOf(w: Where, from: string, to: string, space: boolean, extra: string[]): Promise<DiffFile[]> {
  const [numstat, names, added] = await Promise.all([
    w.git(w.root, diffArgs(['--numstat'], from, to, space)),
    w.git(w.root, diffArgs(['--name-status'], from, to, space)),
    eachLimited(extra, async p => asNew(p, await countUntracked(w.root, p))),
  ])
  const counts = parseNumstat(numstat)
  const listed = parseNameStatus(names).map(f => ({ ...f, ...counts.get(f.path) }))
  return [...listed, ...added].sort((a, b) => a.path.localeCompare(b.path))
}

async function countOf(w: Where, from: string, extra: number): Promise<number> {
  return parseNameStatus(await w.git(w.root, diffArgs(['--name-status'], from, '', false))).length + extra
}

async function commitsOf(w: Where): Promise<Commit[]> {
  if (!w.head) return []
  const range = w.fork ? [`${w.fork}..HEAD`] : ['HEAD']
  const out = await w.git(w.root, ['log', '--no-color', '--no-show-signature', '-z', `-n${COMMITS}`, '--format=%h%x1f%s%x1f%ct', END, ...range])
  return out
    .split('\0')
    .filter(Boolean)
    .map(line => {
      const [sha = '', subject = '', at = '0'] = line.replace(/^\n/, '').split('\x1f')
      return { sha, subject, at: Number(at) * 1000 }
    })
}

const failed = (err: unknown): never => {
  if (err instanceof ChangesError) throw err
  throw new ChangesError(ChangesErrorType.GitFailed, err instanceof Error ? err.message : String(err))
}

const UNKNOWN = ''
const NOT_A_FILE = 'other'

async function sigNow(root: string, path: string): Promise<string> {
  try {
    return await sigOf(root, path)
  } catch (err) {
    if (log.enabled(Level.Debug)) log.debug('changed file unread', { path: join(root, path), err: errorMessage(err) })
    return UNKNOWN
  }
}

async function stateOf(root: string, f: { path: string; old?: string }): Promise<string | null> {
  const sigs = await Promise.all([f.path, ...(f.old ? [f.old] : [])].map(p => sigNow(root, p)))
  return sigs.some(s => s === UNKNOWN || s === NOT_A_FILE) ? null : sigs.join('\0')
}

type Listed = DiffFile & { rev: string; state: string | null }
type List = { git: Git; root: string; from: string; to: string; space: boolean; rev: string; files: ReadonlyMap<string, Listed>; patches: Keeper<Patch> }
const MOST_LISTS = 8
const newest = new Map<string, List>()

const hashOf = (of: unknown): string => createHash('sha1').update(JSON.stringify(of)).digest('hex')
const listKey = (cwd: string, base: Base | undefined, space: boolean): string => [cwd, base ?? '', space].join('\0')

async function keepList(key: string, { git, root, from, to, space }: Omit<List, 'rev' | 'files' | 'patches'>, files: readonly DiffFile[]): Promise<(DiffFile & { rev: string })[]> {
  const states = to ? files.map(() => to) : await eachLimited(files, f => stateOf(root, f))
  const listed = files.map((f, i): Listed => ({ ...f, rev: hashOf([from, to, space, f, states[i]]), state: states[i] }))
  const rev = hashOf([root, from, to, space, listed.map(f => f.rev)])
  const was = newest.get(key)
  newest.delete(key)
  newest.set(key, was?.rev === rev ? was : { git, root, from, to, space, rev, files: new Map(listed.toReversed().map(f => [f.path, f])), patches: keeper(2) })
  for (const old of newest.keys()) {
    if (newest.size <= MOST_LISTS) break
    newest.delete(old)
  }
  return listed.map(({ state: _, ...f }) => f)
}

export function listedSig(cwd: string, { base, space = false }: ChangeOptions, path: string, rev: string): string | null {
  const f = newest.get(listKey(cwd, base, space))?.files.get(path)
  return f?.rev === rev ? (f.state?.split('\0')[0] ?? null) : null
}

async function patchOf({ git, root, from, to, space, files }: List, isFull: boolean): Promise<Patch> {
  const patch = await readPatch(await guarded(git, root), root, { from, to, space, isFull })
  if (to) return patch
  await eachLimited([...patch.byPath.keys()], async path => {
    const f = files.get(path)
    if (!f?.state || (await stateOf(root, f)) !== f.state) patch.byPath.delete(path)
  })
  return patch
}

async function listedDiff(list: List | undefined, path: string, rev: string, isFull: boolean, alone: () => Promise<FileDiff>): Promise<FileDiff> {
  const f = list?.files.get(path)
  if (!list || !f || f.rev !== rev || !f.state) return alone()
  if (!f.untracked) return partOf(list.patches(String(isFull), () => patchOf(list, isFull)), path, part => ({ path, diff: part.slice(0, CUT), isCut: part.length > CUT, rev }), alone)
  if ((await stateOf(list.root, f)) !== f.state) return alone()
  const made = newFileDiff(path, await untrackedText(join(list.root, path)))
  return { path, ...made, rev: (await stateOf(list.root, f)) === f.state ? rev : null }
}

export async function changesOf(git: Git, cwd: string, { base, space = false }: ChangeOptions = {}): Promise<Changes> {
  try {
    const w = await whereOf(git, cwd)
    const chosen: Base = base ?? (w.fork ? 'branch' : 'work')
    const [{ from, to }, loose] = await Promise.all([rangeOf(w, chosen), untracked(w)])
    const [files, work, branch, commits] = await Promise.all([
      filesOf(w, from, to, space, to ? [] : loose),
      countOf(w, w.head ?? EMPTY_TREE, loose.length),
      w.fork ? countOf(w, w.fork, loose.length) : null,
      commitsOf(w),
    ])
    return { root: w.root, branch: w.branch, main: w.main, base: chosen, files: await keepList(listKey(cwd, base, space), { git, root: w.root, from, to, space }, files), counts: { work, branch }, commits }
  } catch (err) {
    return failed(err)
  }
}

export type ReviewFiles = { root: string; from: string; paths: string[]; olds: ReadonlyMap<string, string> }

export async function reviewFiles(git: Git, cwd: string): Promise<ReviewFiles> {
  try {
    const w = await whereOf(git, cwd)
    const { from } = await rangeOf(w, w.fork ? 'branch' : 'work')
    const [out, loose] = await Promise.all([w.git(w.root, diffArgs(['--name-status'], from, '', false)), untracked(w)])
    const listed = parseNameStatus(out)
    return { root: w.root, from, paths: [...new Set([...listed.map(f => f.path), ...loose])], olds: new Map(listed.filter(f => f.status !== 'A').map(f => [f.path, f.old ?? f.path])) }
  } catch (err) {
    return failed(err)
  }
}

async function diffNow(git: Git, cwd: string, path: string, { base, space = false, full = false }: ChangeOptions & { full?: boolean }): Promise<FileDiff> {
  const w = await whereOf(git, cwd)
  const { from, to } = await rangeOf(w, base ?? (w.fork ? 'branch' : 'work'))
  const listed = parseNameStatus(await w.git(w.root, diffArgs(['--name-status'], from, to, space)))
  const one = listed.find(f => f.path === path)
  if (one) {
    const text = await w.git(w.root, [...PATCH, ...(space ? ['-w'] : []), ...(full ? [WHOLE_FILE] : []), END, from, ...(to ? [to] : []), '--', one.path, ...(one.old ? [one.old] : [])])
    return { path, diff: text.slice(0, CUT), isCut: text.length > CUT, rev: null }
  }
  if (!to && (await untracked(w)).includes(path)) return { path, ...newFileDiff(path, await untrackedText(join(w.root, path))), rev: null }
  return { path, diff: '', isCut: false, rev: null }
}

export async function fileDiffOf(git: Git, cwd: string, path: string, { rev, ...how }: ChangeOptions & { full?: boolean; rev?: string }): Promise<FileDiff> {
  const alone = () => diffNow(git, cwd, path, how)
  try {
    return await (rev ? listedDiff(newest.get(listKey(cwd, how.base, how.space ?? false)), path, rev, how.full ?? false, alone) : alone())
  } catch (err) {
    return failed(err)
  }
}

export function newFileDiff(path: string, { text, binary, isCut }: { text: string; binary: boolean; isCut: boolean }): { diff: string; isCut: boolean } {
  const head = `diff --git a/${path} b/${path}\nnew file mode 100644\n`
  if (binary) return { diff: `${head}Binary files /dev/null and b/${path} differ\n`, isCut: false }
  const n = lineCount(text)
  if (!n) return { diff: head, isCut: false }
  const lines = text.split('\n').slice(0, n)
  const body = lines.map(l => `+${l}`).join('\n')
  const tail = text.endsWith('\n') || isCut ? '\n' : '\n\\ No newline at end of file\n'
  const diff = `${head}--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${n} @@\n${body}${tail}`
  return { diff: diff.slice(0, CUT), isCut: isCut || diff.length > CUT }
}
