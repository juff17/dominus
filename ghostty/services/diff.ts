// Reading what git says about a change: the files of a status or a diff
// with their line counts, and a diff's rows. The Diff mode, the approvals
// panel and dominusd's push review all read diffs this way.

import { execFile } from 'node:child_process'

import { runSync } from '../core/proc.ts'
import { t } from '../core/text.ts'

// status is git's letter, '?' when untracked; old is the path before a
// rename or copy.
export type DiffFile = {
  path: string
  old?: string
  status: string
  untracked: boolean
  add: number
  del: number
  binary: boolean
}
export type Counts = { add: number; del: number; binary: boolean }
export type DiffRow = { kind: 'hunk' | 'note'; text: string } | { kind: 'add' | 'del' | 'ctx'; num: number; text: string }

// `git status -z` entries: `XY path`, and for a rename `XY new` then `old`.
// A rename can be in either column: unstaged ones come from `git add -N`.
export function parseStatus(text: string): DiffFile[] {
  const parts = text.split('\0')
  const list: DiffFile[] = []
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]
    if (entry.length < 4) continue
    const x = entry[0]
    const y = entry[1]
    const path = entry.slice(3)
    const old = 'RC'.includes(x) || 'RC'.includes(y) ? parts[++i] : undefined
    const untracked = x === '?'
    const status = untracked ? '?' : x === 'U' || y === 'U' ? 'U' : x !== ' ' ? x : y
    list.push({ path, old, status, untracked, add: 0, del: 0, binary: false })
  }
  return list.sort((a, b) => a.path.localeCompare(b.path))
}

// `git diff --name-status -z <from> <to>`: a status letter (R and C with a
// score after it) then the path, or for a rename the old path then the new.
export function parseNameStatus(text: string): DiffFile[] {
  const parts = text.split('\0')
  const list: DiffFile[] = []
  for (let i = 0; i < parts.length; i++) {
    const status = parts[i][0]
    if (!status) continue
    const old = 'RC'.includes(status) ? parts[++i] : undefined
    list.push({ path: parts[++i], old, status, untracked: false, add: 0, del: 0, binary: false })
  }
  return list.filter(f => f.path).sort((a, b) => a.path.localeCompare(b.path))
}

// `git diff --numstat -z`: `add\tdel\tpath`, or for a rename `add\tdel\t`
// then `old` and `new`; a binary file counts `-`.
export function parseNumstat(text: string): Map<string, Counts> {
  const counts = new Map<string, Counts>()
  const parts = text.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const [add, del, path] = parts[i].split('\t')
    if (del === undefined) continue
    const key = path || (i++, parts[++i])
    counts.set(key, { add: Number(add) || 0, del: Number(del) || 0, binary: add === '-' })
  }
  return counts
}

// Lines are numbered as in the new file, or the old one for a removed line.
// A rename git no longer matches comes back as two files, so each file's
// headers end the hunk before them.
export function parseDiff(text: string): DiffRow[] {
  const rows: DiffRow[] = []
  let oldLine = 0
  let newLine = 0
  let inHunk = false
  for (const line of text.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/.exec(line)
    if (line.startsWith('diff --git ')) {
      inHunk = false
    } else if (hunk) {
      oldLine = Number(hunk[1])
      newLine = Number(hunk[2])
      inHunk = true
      rows.push({ kind: 'hunk', text: line })
    } else if (!inHunk) {
      if (line.startsWith('Binary files')) rows.push({ kind: 'note', text: t('diff.binaryChanged') })
    } else if (line.startsWith('+')) {
      rows.push({ kind: 'add', num: newLine++, text: line.slice(1) })
    } else if (line.startsWith('-')) {
      rows.push({ kind: 'del', num: oldLine++, text: line.slice(1) })
    } else if (line.startsWith(' ')) {
      oldLine++
      rows.push({ kind: 'ctx', num: newLine++, text: line.slice(1) })
    } else if (line.startsWith('\\')) {
      rows.push({ kind: 'note', text: line.slice(2) })
    }
  }
  return rows
}

// A push's diff, all of it or one commit (from=<sha>^ to=<sha>): its files
// with counts, and the unified text, cut at 1 MB: every file's, or `path`'s
// alone (with the path it had, for a rename). `git` throws on a
// failure, so a worktree that's gone never reads as no changes.
export type Git = (cwd: string, args: string[]) => string | Promise<string>

// The folder is a proposal's worktree, which an agent names: its git config
// must not run anything here, so no fsmonitor hook and (below) no textconv.
// Past 20 s it's given up, and a diff past 16 MB is cut there (changeOf
// cuts it at 1 MB anyway).
export const gitOrThrow: Git = (cwd, args) => {
  const r = runSync(['git', '-c', 'core.fsmonitor=', '-C', cwd, ...args], { maxBuffer: 1 << 24, timeout: 20_000 })
  if (!r.ok && r.code === 'ENOBUFS' && r.out.length > 1 << 20) return r.out
  if (!r.ok) throw new Error(r.err.split('\n')[0] || 'git failed')
  return r.out
}

// A git that failed: its exit code (null when it was killed or never ran)
// and what it said, so a caller can tell "no such ref" from a real failure.
export type GitFailure = Error & { exit: number | null; stderr: string }
export const isGitFailure = (e: unknown): e is GitFailure => e instanceof Error && 'stderr' in e

// The same, without holding the loop it runs in: dominusd answers every
// client from one, and a push's diff is three git calls of up to 20 s.
// GIT_OPTIONAL_LOCKS=0: reading a working tree never takes the index lock,
// which would fail an agent's own commit that runs meanwhile.
export const gitAsync: Git = (cwd, args) =>
  new Promise((resolve, reject) => {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
    const child = execFile('git', ['-c', 'core.fsmonitor=', '-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 1 << 24, timeout: 20_000, env }, (err, out, errOut) => {
      if (!err) return resolve(out)
      const code = (err as NodeJS.ErrnoException).code as unknown
      if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && out.length > 1 << 20) return resolve(out)
      const failure = new Error((errOut || err.message).trim().split('\n')[0] || 'git failed') as GitFailure
      failure.exit = typeof code === 'number' ? code : null
      failure.stderr = errOut
      reject(failure)
    })
    child.stdin?.end()
  })

// A ref comes from a request or a proposal file, which an agent writes: one
// that starts with - would be read as an option (--output=<file> writes
// anywhere), so git is told the options ended.
const END = '--end-of-options'

export async function changeOf(git: Git, cwd: string, from: string, to: string, path = '') {
  const counts = parseNumstat(await git(cwd, ['diff', '--no-textconv', '--numstat', '-M', '-z', END, from, to]))
  const files = parseNameStatus(await git(cwd, ['diff', '--no-textconv', '--name-status', '-M', '-z', END, from, to])).map(f => ({ ...f, ...counts.get(f.path) }))
  const one = files.find(f => f.path === path)
  const only = one ? ['--', one.path, ...(one.old ? [one.old] : [])] : []
  const text = path && !one ? '' : await git(cwd, ['diff', '-M', '--no-color', '--no-ext-diff', '--no-textconv', END, from, to, ...only])
  const cut = text.length > 1 << 20
  return { from, to, files, diff: cut ? text.slice(0, 1 << 20) : text, isCut: cut }
}
