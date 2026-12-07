// An agent's changes, for the desktop's Changes tab: what git says changed
// in its folder since a base, file by file, and one file's diff. Three
// bases, as VS Code's source control and a PR's diff give them: the
// uncommitted changes (the working tree against HEAD), the branch against
// main (the working tree against where the branch left main, committed or
// not), and one commit of the branch.

import { lstat, open, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { errorMessage, logger } from '../core/log.ts'
import { type DiffFile, type Git, isGitFailure, parseNameStatus, parseNumstat } from './diff.ts'

const log = logger('dominusd')

export type Base = 'work' | 'branch' | (string & {})
export type Commit = { sha: string; subject: string; at: number }
export type Changes = {
  root: string
  branch: string | null
  main: string | null
  base: Base
  files: DiffFile[]
  counts: { work: number; branch: number | null }
  commits: Commit[]
}
export type FileDiff = { path: string; diff: string; isCut: boolean }
export type ChangeOptions = { base?: Base; space?: boolean }

// A ref comes from a request, so git is told the options ended before it
// (services/diff.ts says why).
const END = '--end-of-options'
// What a root commit's parent, or a repo with no commit yet, is compared
// from: git's empty tree.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const CUT = 1 << 20
// Untracked files past these aren't read: a tree whose .gitignore misses
// node_modules lists tens of thousands, each a read.
const MAX_UNTRACKED = 1000
const MAX_READ = 2 * 1024 * 1024
const COMMITS = 30

export const isCommit = (s: string): boolean => /^[0-9a-f]{4,64}$/i.test(s)

export class ChangesError extends Error {
  type: 'not-a-repo' | 'no-main' | 'git-failed'
  constructor(type: ChangesError['type'], message: string) {
    super(message)
    this.type = type
  }
}

// git, with only "there's none" read as null: a ref that isn't there, no
// common commit, a detached HEAD (exit 1 and nothing said). A timeout, a
// refused repo or a folder that's gone still fail.
const maybe = async (git: Git, cwd: string, args: string[]): Promise<string | null> => {
  try {
    return (await git(cwd, args)).trim() || null
  } catch (err) {
    if (isGitFailure(err) && err.exit === 1 && !err.stderr.trim()) return null
    throw err
  }
}

// The working tree is the agent's, and so is the repo's own config: diffing
// against it would run the clean filters it names (.gitattributes and
// .git/config) and an index hook. So no hooks, and every filter the repo or
// worktree defines is blanked; yours (global, system), like Git LFS, stay.
async function guarded(git: Git, root: string): Promise<Git> {
  let listed = ''
  try {
    listed = await git(root, ['config', '-z', '--show-scope', '--includes', '--get-regexp', '^filter\\.'])
  } catch (err) {
    if (!(isGitFailure(err) && err.exit === 1)) throw err
  }
  const parts = listed.split('\0')
  const drivers = new Set<string>()
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [scope, entry] = [parts[i], parts[i + 1]]
    const key = entry.split('\n')[0]
    if (scope !== 'system' && scope !== 'global') drivers.add(key.slice('filter.'.length, key.lastIndexOf('.')))
  }
  const off = [...drivers].flatMap(d => ['clean', 'smudge', 'process'].flatMap(k => ['-c', `filter.${d}.${k}=`]).concat('-c', `filter.${d}.required=false`))
  const pre = ['-c', 'core.hooksPath=/dev/null', ...off]
  return (cwd, args) => git(cwd, [...pre, ...args])
}

// The branch a branch is compared with: main or master here, else the
// remote's default. null when there's none.
async function mainOf(git: Git, root: string): Promise<string | null> {
  for (const name of ['main', 'master']) if (await maybe(git, root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])) return name
  const remote = await maybe(git, root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
  return remote
}

// Where the folder's repo is, its HEAD (null before the first commit), its
// branch (null when detached) and what the branch base compares from: null
// when there's no main, or the branch is main.
// `git` is the guarded one for the repo, to read it with from here on.
type Where = { root: string; head: string | null; branch: string | null; main: string | null; fork: string | null; git: Git }
async function whereOf(plain: Git, cwd: string): Promise<Where> {
  let root = ''
  try {
    root = (await plain(cwd, ['rev-parse', '--show-toplevel'])).trim()
  } catch (err) {
    if (isGitFailure(err) && /not a git repository/i.test(err.message)) throw new ChangesError('not-a-repo', `${cwd} isn't in a git repository`)
    throw err
  }
  const git = await guarded(plain, root)
  const head = await maybe(git, root, ['rev-parse', '--verify', '--quiet', 'HEAD'])
  const name = await maybe(git, root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  const main = head ? await mainOf(git, root) : null
  const onMain = main !== null && (name === main || `origin/${name}` === main)
  const fork = main && !onMain ? await maybe(git, root, ['merge-base', END, main, 'HEAD']) : null
  return { root, head, branch: name, main: fork ? main : null, fork, git }
}

// What a base compares: from a commit or tree to another, or to the working
// tree when `to` is ''. A commit's parent is its first, or the empty tree
// for a root commit.
async function rangeOf(w: Where, base: Base): Promise<{ from: string; to: string }> {
  const { git } = w
  if (base === 'work') return { from: w.head ?? EMPTY_TREE, to: '' }
  if (base === 'branch') {
    if (!w.fork) throw new ChangesError('no-main', w.head ? 'There is no main or master branch to compare this branch with' : 'There are no commits yet')
    return { from: w.fork, to: '' }
  }
  const sha = await maybe(git, w.root, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])
  if (!sha) throw new ChangesError('git-failed', `There's no commit ${base}`)
  return { from: (await maybe(git, w.root, ['rev-parse', '--verify', '--quiet', `${sha}^`])) ?? EMPTY_TREE, to: sha }
}

const diffArgs = (what: string[], from: string, to: string, space: boolean): string[] => ['diff', '--no-textconv', '-M', '-z', ...what, ...(space ? ['-w'] : []), END, from, ...(to ? [to] : [])]

// The files git lists as untracked, those .gitignore leaves out aside. The
// sandbox leaves empty files at paths it hides (.idea), which a folder
// pattern (.idea/) doesn't match, so those are checked as folders.
async function untracked(w: Where): Promise<string[]> {
  const out = await w.git(w.root, ['ls-files', '--others', '--exclude-standard', '-z'])
  const paths = out.split('\0').filter(Boolean).slice(0, MAX_UNTRACKED)
  const empty = (await eachLimited(paths, async p => ((await isEmpty(join(w.root, p))) ? `${p}/` : ''))).filter(Boolean)
  if (!empty.length) return paths
  const asFolders = await ignoredOf(w, empty)
  return paths.filter(p => !asFolders.has(`${p}/`))
}

// Inside a sandbox the empty file reads as /dev/null.
async function isEmpty(full: string): Promise<boolean> {
  try {
    const st = await lstat(full)
    return st.size === 0 && (st.isFile() || st.isCharacterDevice())
  } catch (err) {
    if (log.enabled('debug')) log.debug('untracked file unread', { path: full, err: errorMessage(err) })
    return false
  }
}

// No -z: it needs stdin. A name git quotes stays listed.
async function ignoredOf(w: Where, paths: string[]): Promise<Set<string>> {
  try {
    return new Set((await w.git(w.root, ['-c', 'core.quotePath=false', 'check-ignore', '--no-index', '--', ...paths])).split('\n').filter(Boolean))
  } catch (err) {
    if (isGitFailure(err) && err.exit === 1) return new Set()
    throw err
  }
}

// An untracked file's text as git would show it: a link's target, or the
// file's bytes, read up to a cap; binary when it holds a NUL.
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

// A new file's lines, counted a chunk at a time rather than read whole; a
// link counts its target's one line. Binary when a NUL comes in its first
// 8 KB, or when it's past the cap, as the TUI's Diff mode counts.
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

// Each new file's count, kept while its size and time stay: the tab reads
// the list every few seconds, and a file is read again only once it changed.
// One entry a file, so a file rewritten every second doesn't pile them up.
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
    // Gone since git listed it, or unreadable: it counts nothing until the
    // next read. Asked every few seconds, so only at debug.
    counted.delete(full)
    if (log.enabled('debug')) log.debug('line count unread', { path: full, err: errorMessage(err) })
    return { add: 0, binary: false }
  }
}

// At most this many files open at once while counting.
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
  const counts = parseNumstat(await w.git(w.root, diffArgs(['--numstat'], from, to, space)))
  const listed = parseNameStatus(await w.git(w.root, diffArgs(['--name-status'], from, to, space))).map(f => ({ ...f, ...counts.get(f.path) }))
  const added = await eachLimited(extra, async p => asNew(p, await countUntracked(w.root, p)))
  return [...listed, ...added].sort((a, b) => a.path.localeCompare(b.path))
}

// How many files each of the two working-tree bases lists, for the picker.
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

// git throws on a failure, so a folder that's gone never reads as no changes.
const failed = (err: unknown): never => {
  if (err instanceof ChangesError) throw err
  throw new ChangesError('git-failed', err instanceof Error ? err.message : String(err))
}

export async function changesOf(git: Git, cwd: string, { base, space = false }: ChangeOptions = {}): Promise<Changes> {
  try {
    const w = await whereOf(git, cwd)
    const chosen: Base = base ?? (w.fork ? 'branch' : 'work')
    const { from, to } = await rangeOf(w, chosen)
    // New files count in both working-tree bases, and in no commit.
    const loose = await untracked(w)
    const [files, work, branch, commits] = await Promise.all([
      filesOf(w, from, to, space, to ? [] : loose),
      countOf(w, w.head ?? EMPTY_TREE, loose.length),
      w.fork ? countOf(w, w.fork, loose.length) : null,
      commitsOf(w),
    ])
    return { root: w.root, branch: w.branch, main: w.main, base: chosen, files, counts: { work, branch }, commits }
  } catch (err) {
    return failed(err)
  }
}

// The files to review before an agent leaves Done: the default base's (the
// branch against main, else the uncommitted changes), paths only, so the
// watch can ask every few seconds without counting lines.
export async function reviewFiles(git: Git, cwd: string): Promise<{ root: string; paths: string[] }> {
  try {
    const w = await whereOf(git, cwd)
    const { from } = await rangeOf(w, w.fork ? 'branch' : 'work')
    const [listed, loose] = await Promise.all([w.git(w.root, diffArgs(['--name-status'], from, '', false)), untracked(w)])
    return { root: w.root, paths: [...new Set([...parseNameStatus(listed).map(f => f.path), ...loose])] }
  } catch (err) {
    return failed(err)
  }
}

// One file's diff against the base, the whole file as context when `full`.
// Only a file the base lists: a path from a request never names another
// file to read. '' for one it doesn't list (gone since).
export async function fileDiffOf(git: Git, cwd: string, path: string, { base, space = false, full = false }: ChangeOptions & { full?: boolean }): Promise<FileDiff> {
  try {
    const w = await whereOf(git, cwd)
    const { from, to } = await rangeOf(w, base ?? (w.fork ? 'branch' : 'work'))
    const listed = parseNameStatus(await w.git(w.root, diffArgs(['--name-status'], from, to, space)))
    const one = listed.find(f => f.path === path)
    if (one) {
      const text = await w.git(w.root, ['diff', '-M', '--no-color', '--no-ext-diff', '--no-textconv', ...(space ? ['-w'] : []), ...(full ? ['-U1000000'] : []), END, from, ...(to ? [to] : []), '--', one.path, ...(one.old ? [one.old] : [])])
      return { path, diff: text.slice(0, CUT), isCut: text.length > CUT }
    }
    if (!to && (await untracked(w)).includes(path)) return { path, ...newFileDiff(path, await untrackedText(join(w.root, path))) }
    return { path, diff: '', isCut: false }
  } catch (err) {
    return failed(err)
  }
}

// A new file's diff as git writes one, every line added.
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
