import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { Logger } from '../core/log.ts'
import type { Runner } from '../core/proc.ts'

type Io = { run: Runner; log: Pick<Logger, 'info' | 'error'> }
export type Made = { path: string; branch: string } | { err: string }
export type TicketTree = { path: string; branch: string; found: boolean } | { err: string }

const worktrees = (repo: string): string => join(repo, '.claude', 'worktrees')

export async function newWorktree(io: Io, cwd: string, name: string, branchOf: (dir: string) => string): Promise<Made> {
  const repo = realpathSync(cwd)
  let err = ''
  for (let n = 1; n <= 9; n++) {
    const dir = n === 1 ? name : `${name}-${n}`
    const path = join(worktrees(repo), dir)
    if (existsSync(path)) continue
    const branch = branchOf(dir)
    const r = await io.run(['git', '-C', repo, 'worktree', 'add', '-b', branch, path, 'HEAD'])
    if (r.ok) {
      io.log.info('agent worktree made', { id: name, path, branch })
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
  const list = await io.run(['git', '-C', repo, 'worktree', 'list', '--porcelain'])
  if (!list.ok) return { err: (list.err || list.out).trim() }
  let own: { path: string; branch: string } | null = null
  for (const entry of list.out.split('\n\n')) {
    const path = entry.match(/^worktree (.+)$/m)?.[1]
    const branch = entry.match(/^branch refs\/heads\/(.+)$/m)?.[1]
    if (!path || !branch || !has(branch)) continue
    if (path !== repo) return { path, branch, found: true }
    own = { path, branch }
  }
  if (own) return { ...own, found: true }
  const refs = await io.run(['git', '-C', repo, 'for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin'])
  if (!refs.ok) return { err: (refs.err || refs.out).trim() }
  const names = refs.out.split('\n').filter(Boolean)
  const local = names.filter(r => r.startsWith('refs/heads/')).map(r => r.slice('refs/heads/'.length))
  const remote = names.filter(r => r.startsWith('refs/remotes/origin/')).map(r => r.slice('refs/remotes/origin/'.length))
  const branch = local.find(has) ?? remote.find(b => b !== 'HEAD' && has(b))
  if (branch) {
    const path = join(worktrees(repo), branch)
    const add = local.includes(branch) ? [path, branch] : ['--track', '-b', branch, path, `origin/${branch}`]
    const r = await io.run(['git', '-C', repo, 'worktree', 'add', ...add])
    if (!r.ok) {
      const err = (r.err || r.out).trim()
      io.log.error('agent worktree not made', { id: key, branch, err })
      return { err }
    }
    io.log.info('agent worktree made', { id: key, path, branch })
    return { path, branch, found: true }
  }
  if (!fresh) return null
  const made = await newWorktree(io, repo, fresh, dir => dir)
  return 'err' in made ? made : { ...made, found: false }
}
