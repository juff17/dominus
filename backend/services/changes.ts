import { createHash } from 'node:crypto'
import { lstat, open, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { LIST_FILTERS, withoutRepoFilters } from '../core/git.ts'
import { keeper } from '../core/keeper.ts'
import { Level, errorMessage, logger } from '../core/log.ts'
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
  rev: string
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

type Listed = { sig: string; rev: string; untracked: boolean }
type List = { w: Where; from: string; to: string; space: boolean; files: ReadonlyMap<string, Listed> }
const MOST_LISTS = 8
const MOST_PATCHES = 6
const lists = new Map<string, List>()
const patches = keeper<Patch>(MOST_PATCHES)

const hashOf = (of: unknown): string => createHash('sha1').update(JSON.stringify(of)).digest('hex')
const listKey = (cwd: string, rev: string): string => `${cwd}\0${rev}`

async function keepList(w: Where, cwd: string, { from, to, space, files }: { from: string; to: string; space: boolean; files: readonly DiffFile[] }): Promise<{ rev: string; files: (DiffFile & { rev: string })[] }> {
  const sigs = to ? files.map(() => to) : await eachLimited(files, f => sigNow(w.root, f.path))
  const withRev = files.map((f, i) => ({ ...f, rev: hashOf([from, to, space, f, sigs[i]]) }))
  const rev = hashOf([w.root, from, to, space, withRev.map(f => f.rev)])
  const key = listKey(cwd, rev)
  lists.delete(key)
  lists.set(key, { w, from, to, space, files: new Map(withRev.map((f, i) => [f.path, { sig: sigs[i], rev: f.rev, untracked: f.untracked }])) })
  for (const old of lists.keys()) {
    if (lists.size <= MOST_LISTS) break
    lists.delete(old)
  }
  return { rev, files: withRev }
}

async function patchOf({ w, from, to, space, files }: List, isFull: boolean): Promise<Patch> {
  const patch = await readPatch(w.git, w.root, { from, to, space, isFull })
  if (!to) await eachLimited([...patch.byPath.keys()], async p => (await sigNow(w.root, p)) === files.get(p)?.sig || patch.byPath.delete(p))
  return patch
}

async function listedDiff(cwd: string, path: string, rev: string, isFull: boolean, alone: () => Promise<FileDiff>): Promise<FileDiff> {
  const list = lists.get(listKey(cwd, rev))
  const f = list?.files.get(path)
  if (!list || !f || f.sig === UNKNOWN || f.sig === NOT_A_FILE) return alone()
  if (f.untracked) {
    const made = newFileDiff(path, await untrackedText(join(list.w.root, path)))
    return { path, ...made, rev: (await sigNow(list.w.root, path)) === f.sig ? f.rev : null }
  }
  const patch = patches(`${listKey(cwd, rev)}\0${isFull}`, () => patchOf(list, isFull))
  return partOf(patch, path, part => ({ path, diff: part.slice(0, CUT), isCut: part.length > CUT, rev: f.rev }), alone)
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
    return { root: w.root, branch: w.branch, main: w.main, base: chosen, ...(await keepList(w, cwd, { from, to, space, files })), counts: { work, branch }, commits }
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
    return await (rev ? listedDiff(cwd, path, rev, how.full ?? false, alone) : alone())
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
