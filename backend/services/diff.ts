// Reading what git says about a change: the files of a diff with their line
// counts, for dominusd's review of a push.

import { execFile } from 'node:child_process'

import { runSync } from '../core/proc.ts'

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

// With `full`, one file's diff has the whole file as context: what its code
// is coloured from.
export async function changeOf(git: Git, cwd: string, from: string, to: string, path = '', full = false) {
  const counts = parseNumstat(await git(cwd, ['diff', '--no-textconv', '--numstat', '-M', '-z', END, from, to]))
  const files = parseNameStatus(await git(cwd, ['diff', '--no-textconv', '--name-status', '-M', '-z', END, from, to])).map(f => ({ ...f, ...counts.get(f.path) }))
  const one = files.find(f => f.path === path)
  const only = one ? ['--', one.path, ...(one.old ? [one.old] : [])] : []
  const text = path && !one ? '' : await git(cwd, ['diff', '-M', '--no-color', '--no-ext-diff', '--no-textconv', ...(one && full ? ['-U1000000'] : []), END, from, to, ...only])
  const cut = text.length > 1 << 20
  return { from, to, files, diff: cut ? text.slice(0, 1 << 20) : text, isCut: cut }
}
