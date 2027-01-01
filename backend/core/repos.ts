import { existsSync, readdirSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { logger, warnOnce } from './log.ts'

const log = logger('folders')

export const isDir = (path: string): boolean => {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false
  } catch (err) {
    warnOnce(log, 'folder unreadable', err, { path })
    return false
  }
}

export const TREES = /^(.*)\/\.claude\/worktrees\/(.+)$/
export const LEAVING = /\/\.claude\/worktrees\/\.remov(?:ing|ed)-[0-9a-f]{6}-/

export function treeAt(dir: string): { repo: string; path: string } | null {
  const [, repo, rest] = TREES.exec(dir) ?? []
  if (!repo || !rest) return null
  let path = join(repo, '.claude', 'worktrees')
  for (const part of rest.split('/').filter(Boolean)) {
    path = join(path, part)
    if (existsSync(join(path, '.git'))) return { repo, path }
  }
  return null
}

export function isSessionTree(repo: string, path: string): boolean {
  const root = `${join(repo, '.claude', 'worktrees')}/`
  return isAbsolute(repo) && path.startsWith(root) && path !== root && path === resolve(path)
}

export const holdsTrees = (porcelain: string, path: string): boolean => porcelain.split('\n').some(l => l.startsWith(`worktree ${path}/`))

export function branchAt(porcelain: string, path: string): string | null {
  for (const entry of porcelain.split('\n\n')) {
    if (entry.match(/^worktree (.+)$/m)?.[1] !== path) continue
    return entry.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null
  }
  return null
}

export function checkoutOf(dir: string): string {
  const tree = treeAt(dir)
  return tree?.path === dir ? tree.repo : dir
}

const SKIP = new Set(['node_modules', '.git', '.claude', '.cache', 'vendor', 'target', 'dist', 'build'])

export function reposUnder(root: string, depth = 3, limit = 4000): string[] {
  const out: string[] = []
  let read = 0
  const walk = (dir: string, left: number): void => {
    if (read++ > limit) return
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch (err) {
      warnOnce(log, 'folder skipped in the search for repos', err, { path: dir })
      return
    }
    if (names.includes('.git')) {
      out.push(dir)
      return
    }
    if (left <= 0) return
    for (const name of names) if (!name.startsWith('.') && !SKIP.has(name) && isDir(join(dir, name))) walk(join(dir, name), left - 1)
  }
  walk(root, depth)
  return out
}
