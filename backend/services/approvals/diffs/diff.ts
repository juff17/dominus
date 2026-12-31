import { count } from '../../../core/coerce.ts'
import { NO_FSMONITOR } from '../../../core/git.ts'
import { keeper } from '../../../core/keeper.ts'
import { Level, errorMessage, logger } from '../../../core/log.ts'
import { execFile } from 'node:child_process'

const log = logger('dominusd')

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

export function parseNumstat(text: string): Map<string, Counts> {
  const counts = new Map<string, Counts>()
  const parts = text.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const [add, del, path] = parts[i].split('\t')
    if (del === undefined) continue
    const key = path || (i++, parts[++i])
    if (key) counts.set(key, { add: count(add), del: count(del), binary: add === '-' })
  }
  return counts
}

export type Git = (cwd: string, args: string[]) => string | Promise<string>

export type GitFailure = Error & { exit: number | null; stderr: string }
export const isGitFailure = (e: unknown): e is GitFailure => e instanceof Error && 'stderr' in e

const MAX_OUT = 1 << 24

export const gitAsync: Git = (cwd, args) =>
  new Promise((resolve, reject) => {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
    const child = execFile('git', [...NO_FSMONITOR, '-C', cwd, ...args], { encoding: 'utf8', maxBuffer: MAX_OUT, timeout: 20_000, env }, (err, out, errOut) => {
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

const END = '--end-of-options'

export const PATCH = ['-c', 'core.quotePath=false', 'diff', '-M', '--no-color', '--no-ext-diff', '--no-textconv', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/']
const FILE = 'diff --git '
export const WHOLE_FILE = '-U1000000'

type Range = { from: string; to: string; isFull: boolean; space?: boolean }
export type Patch = { text: string; byPath: Map<string, string> }

function pathOf(part: string): string | null {
  const hunks = part.indexOf('\n@@ ')
  const [first, ...head] = (hunks < 0 ? part : part.slice(0, hunks)).split('\n')
  const after = (start: string) => head.find(l => l.startsWith(start))?.slice(start.length).replace(/\t$/, '')
  const named = after('rename to ') ?? after('copy to ') ?? after('+++ b/') ?? after('--- a/')
  if (named !== undefined) return named.startsWith('"') ? null : named
  const both = first.slice(FILE.length)
  const half = (both.length - 1) / 2
  const [a, b] = [both.slice(0, half), both.slice(half + 1)]
  return a.startsWith('a/') && b.startsWith('b/') && a.slice(2) === b.slice(2) ? a.slice(2) : null
}

function splitPatch(text: string, isCut = false): Map<string, string> {
  const byPath = new Map<string, string>()
  let last: string | null = null
  let start = text.startsWith(FILE) ? 0 : text.indexOf(`\n${FILE}`) + 1
  while (text.startsWith(FILE, start)) {
    const next = text.indexOf(`\n${FILE}`, start) + 1
    const part = text.slice(start, next || text.length)
    last = pathOf(part)
    if (last !== null) byPath.set(last, (byPath.get(last) ?? '') + part)
    if (!next) break
    start = next
  }
  if (isCut && last !== null) byPath.delete(last)
  return byPath
}

export async function readPatch(git: Git, cwd: string, { from, to, isFull, space = false }: Range): Promise<Patch> {
  const text = await git(cwd, [...PATCH, ...(space ? ['-w'] : []), ...(isFull ? [WHOLE_FILE] : []), END, from, ...(to ? [to] : [])])
  return { text, byPath: splitPatch(text, Buffer.byteLength(text) >= MAX_OUT) }
}

export async function partOf<T>(patch: Promise<Patch>, path: string, shown: (part: string) => T, alone: () => Promise<T>): Promise<T> {
  try {
    const part = (await patch).byPath.get(path)
    if (part !== undefined) return shown(part)
    if (log.enabled(Level.Debug)) log.debug('file not in the whole diff, so it is read alone', { path })
  } catch (err) {
    log.warn('whole diff unread, so one file is read alone', { path, err: errorMessage(err) })
  }
  return alone()
}

const COMMIT = /^[0-9a-f]{40,64}\^?$/i
const MOST_KEPT = 4
const lists = keeper<DiffFile[]>(MOST_KEPT)
const patches = keeper<Patch>(MOST_KEPT)

async function listOf(git: Git, cwd: string, from: string, to: string): Promise<DiffFile[]> {
  const [counts, names] = await Promise.all(['--numstat', '--name-status'].map(what => git(cwd, ['diff', '--no-textconv', what, '-M', '-z', END, from, to])))
  const byPath = parseNumstat(counts)
  return parseNameStatus(names).map(f => ({ ...f, ...byPath.get(f.path) }))
}

export async function changeOf(git: Git, cwd: string, from: string, to: string, path = '', full = false) {
  const isFixed = COMMIT.test(from) && COMMIT.test(to)
  const key = [cwd, from, to].join('\0')
  const list = () => listOf(git, cwd, from, to)
  const patch = (isFull: boolean) => {
    const read = () => readPatch(git, cwd, { from, to, isFull })
    return isFixed ? patches(`${key}\0${isFull}`, read) : read()
  }
  const [files, whole] = await Promise.all([isFixed ? lists(key, list) : list(), path ? null : patch(false)])
  const one = files.find(f => f.path === path)
  const alone = async (f: DiffFile) => git(cwd, [...PATCH, ...(full ? [WHOLE_FILE] : []), END, from, to, '--', f.path, ...(f.old ? [f.old] : [])])
  const text = whole ? whole.text : !one ? '' : isFixed ? await partOf(patch(full), path, part => part, () => alone(one)) : await alone(one)
  const cut = text.length > 1 << 20
  return { from, to, files, diff: cut ? text.slice(0, 1 << 20) : text, isCut: cut }
}
