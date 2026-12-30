import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { NO_FSMONITOR, SAFE_GIT } from '../core/git.ts'
import type { Logger } from '../core/log.ts'
import type { Runner } from '../core/proc.ts'
import { TREES, treeAt } from '../core/repos.ts'

type Io = { run: Runner; log: Pick<Logger, 'info' | 'warn' | 'error'>; fetch?: boolean }
export type Made = { path: string; branch: string } | { err: string }
export type TicketTree = { path: string; branch: string; found: boolean } | { err: string }

const worktrees = (repo: string): string => join(repo, '.claude', 'worktrees')
const flat = (branch: string): string => branch.replaceAll('/', '-')
const nameAt = (name: string, n: number): string => (n === 1 ? flat(name) : `${flat(name)}-${n}`)
const isMissing = (path: string): boolean => !existsSync(join(path, '.git'))

async function prune(io: Io, repo: string): Promise<void> {
  const r = await io.run(['git', ...NO_FSMONITOR, '-C', repo, 'worktree', 'prune'])
  if (!r.ok) io.log.warn('worktrees not pruned', { path: repo, err: (r.err || r.out).trim() })
}

const UPLOAD = '--upload-pack=git-upload-pack'
const NET = { timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }

async function fetchOrigin(io: Io, repo: string): Promise<boolean> {
  const remotes = await io.run(['git', ...NO_FSMONITOR, '-C', repo, 'remote'])
  if (!remotes.ok || !remotes.out.split('\n').includes('origin')) return false
  if (io.fetch === false) return true
  const r = await io.run(['git', ...SAFE_GIT, '-C', repo, 'fetch', '--quiet', UPLOAD, 'origin'], NET)
  if (!r.ok) io.log.warn('worktree fetch failed', { path: repo, err: (r.err || r.out).trim() })
  return true
}

async function originDefault(io: Io, repo: string): Promise<string> {
  const head = async () => {
    const r = await io.run(['git', ...NO_FSMONITOR, '-C', repo, 'symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])
    return r.ok ? r.out.trim() : ''
  }
  let ref = await head()
  if (!ref) {
    const r = await io.run(['git', ...SAFE_GIT, '-C', repo, 'ls-remote', '--symref', UPLOAD, 'origin', 'HEAD'], NET)
    const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(r.out)?.[1]
    if (r.ok && branch) await io.run(['git', ...NO_FSMONITOR, '-C', repo, 'remote', 'set-head', 'origin', branch])
    else io.log.warn('origin default branch unknown', { path: repo, err: (r.err || r.out).trim() })
    ref = await head()
  }
  if (ref && (await io.run(['git', ...NO_FSMONITOR, '-C', repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).ok) return ref
  return 'HEAD'
}

export async function newWorktree(io: Io, cwd: string, name: string, branchOf: (dir: string) => string): Promise<Made> {
  const repo = realpathSync(cwd)
  const base = (await fetchOrigin(io, repo)) ? await originDefault(io, repo) : 'HEAD'
  let err = ''
  for (let n = 1; n <= 9; n++) {
    const dir = nameAt(name, n)
    const path = join(worktrees(repo), dir)
    if (existsSync(path)) continue
    const branch = branchOf(dir)
    const r = await io.run(['git', ...NO_FSMONITOR, '-C', repo, 'worktree', 'add', '--no-track', '-b', branch, path, base])
    if (r.ok) {
      io.log.info('agent worktree made', { id: name, path, branch, base })
      return { path, branch }
    }
    err = (r.err || r.out).trim()
    if (!/already exists/.test(err)) break
  }
  io.log.error('agent worktree not made', { id: name, err })
  return { err: err || 'every name is taken' }
}

const holdsKey = (key: string) => {
  const re = new RegExp(`(^|[^a-z0-9])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^0-9])`, 'i')
  return (branch: string) => re.test(branch)
}

export async function ticketWorktree(io: Io, cwd: string, key: string, fresh: string | null): Promise<TicketTree | null> {
  const repo = realpathSync(cwd)
  const has = holdsKey(key)
  await fetchOrigin(io, repo)
  const list = await io.run(['git', ...NO_FSMONITOR, '-C', repo, 'worktree', 'list', '--porcelain'])
  if (!list.ok) return { err: (list.err || list.out).trim() }
  const listed = list.out.split('\n\n').flatMap(entry => {
    const path = entry.match(/^worktree (.+)$/m)?.[1]
    const branch = entry.match(/^branch refs\/heads\/(.+)$/m)?.[1]
    return path && branch && has(branch) ? [{ path, branch }] : []
  })
  const trees = listed.filter(tree => !isMissing(tree.path))
  const tree = trees.find(({ path }) => path !== repo) ?? trees[0]
  if (tree) return { ...tree, found: true }
  if (listed.length) await prune(io, repo)
  const refs = await io.run(['git', ...NO_FSMONITOR, '-C', repo, 'for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin'])
  if (!refs.ok) return { err: (refs.err || refs.out).trim() }
  const names = refs.out.split('\n').filter(Boolean)
  const local = names.filter(r => r.startsWith('refs/heads/')).map(r => r.slice('refs/heads/'.length))
  const remote = names.filter(r => r.startsWith('refs/remotes/origin/')).map(r => r.slice('refs/remotes/origin/'.length))
  const branch = local.find(b => b === listed[0]?.branch) ?? local.find(has) ?? remote.find(b => b !== 'HEAD' && has(b))
  if (branch) {
    const path = Array.from({ length: 9 }, (_, i) => join(worktrees(repo), nameAt(branch, i + 1))).find(p => !existsSync(p))
    if (!path) return { err: 'every name is taken' }
    const add = local.includes(branch) ? [path, branch] : ['--track', '-b', branch, path, `origin/${branch}`]
    const r = await io.run(['git', ...NO_FSMONITOR, '-C', repo, 'worktree', 'add', ...add])
    if (!r.ok) {
      const err = (r.err || r.out).trim()
      io.log.error('agent worktree not made', { id: key, branch, err })
      return { err }
    }
    io.log.info('agent worktree made', { id: key, path, branch })
    return { path, branch, found: true }
  }
  if (!fresh) return null
  const made = await newWorktree({ ...io, fetch: false }, repo, fresh, dir => dir)
  return 'err' in made ? made : { ...made, found: false }
}

export function worktreeOf(cwd: string, branch: string): { repo: string; dir: string } | null {
  const [, repo, dir] = TREES.exec(cwd) ?? []
  if (!repo || !dir) return null
  const tree = treeAt(cwd)
  const isRoot = tree ? tree.path === cwd : !dir.includes('/') || dir === branch
  return isRoot ? { repo, dir } : null
}

export type Reopened = { path: string; branch: string; isMoved: boolean } | { err: string }

export async function reopenWorktree(io: Io, cwd: string, branch: string): Promise<Reopened> {
  const at = worktreeOf(cwd, branch)
  if (!at) return { err: `${cwd} is not a worktree` }
  const repo = at.repo
  const dir = flat(at.dir)
  const commit = async (ref: string) => (await io.run(['git', ...NO_FSMONITOR, '-C', repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).ok
  const remote = await fetchOrigin(io, repo)
  const local = Boolean(branch) && (await commit(`refs/heads/${branch}`))
  const tracked = !local && Boolean(branch) && remote && (await commit(`refs/remotes/origin/${branch}`))
  const add = async (args: string[], path: string, name: string): Promise<Reopened | string> => {
    const r = await io.run(['git', ...NO_FSMONITOR, '-C', repo, 'worktree', 'add', ...args])
    if (r.ok) {
      io.log.info('agent worktree made', { id: dir, path, branch: name })
      return { path, branch: name, isMoved: path !== cwd }
    }
    return (r.err || r.out).trim()
  }
  const name = branch || `worktree-${dir}`
  if (!existsSync(cwd)) {
    await prune(io, repo)
    const args = local ? [cwd, name] : tracked ? ['--track', '-b', name, cwd, `origin/${name}`] : ['--no-track', '-b', name, cwd, remote ? await originDefault(io, repo) : 'HEAD']
    const made = await add(args, cwd, name)
    if (typeof made !== 'string') return made
    io.log.error('agent worktree not made', { id: dir, branch: name, err: made })
    return { err: made }
  }
  const head = await io.run(['git', ...NO_FSMONITOR, '-C', cwd, 'rev-parse', 'HEAD'])
  if (!head.ok) return { err: (head.err || head.out).trim() }
  let err = ''
  for (let n = 2; n <= 9; n++) {
    const path = join(worktrees(repo), `${dir}-${n}`)
    if (existsSync(path)) continue
    const made = await add(['--no-track', '-b', `${name}-${n}`, path, head.out.trim()], path, `${name}-${n}`)
    if (typeof made !== 'string') return made
    err = made
    if (!/already exists/.test(err)) break
  }
  io.log.error('agent worktree not made', { id: dir, err })
  return { err: err || 'every name is taken' }
}
