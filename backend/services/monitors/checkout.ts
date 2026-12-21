import { dirname, isAbsolute, join, resolve } from 'node:path'
import { readTextFile } from '../../core/json.ts'
import { logger, onceLogger } from '../../core/log.ts'
import { isDir, reposUnder } from '../../core/repos.ts'

const log = logger('monitors')

export function remoteKey(url: string): string | null {
  const u = url.trim()
  const scheme = /^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(u)
  const scp = scheme ? null : /^(?:[^@/]+@)?([^/:]+):(?!\/\/)(.+)$/.exec(u)
  const m = scheme ?? scp
  if (!m) return null
  const path = m[2].replace(/\/+$/, '').replace(/\.git$/, '')
  return path ? `${m[1]}/${path}`.toLowerCase() : null
}

export const repoKey = (host: string, repo: string): string => `${host.replace(/:\d+$/, '')}/${repo}`.toLowerCase()

export const remotesIn = (config: string): string[] => [...config.matchAll(/^\s*url\s*=\s*(.+?)\s*$/gm)].map(m => m[1])

const readText = (path: string): string | null => readTextFile(path, onceLogger(log)) ?? null

export function gitConfigOf(dir: string): string | null {
  const dotGit = join(dir, '.git')
  if (isDir(dotGit)) return join(dotGit, 'config')
  const pointer = readText(dotGit)?.match(/^gitdir:\s*(.+)$/m)?.[1]
  if (!pointer) return null
  const gitDir = resolve(dir, pointer)
  const common = readText(join(gitDir, 'commondir'))?.trim()
  return join(common ? (isAbsolute(common) ? common : resolve(gitDir, common)) : gitDir, 'config')
}

export function repoRootOf(dir: string): string | null {
  for (let d = dir; d && d !== '/'; d = dirname(d)) {
    if (isDir(join(d, '.git')) || readText(join(d, '.git')) !== null) return d.replace(/\/\.claude\/worktrees\/[^/]+$/, '')
  }
  return null
}

export function findCheckouts(known: readonly string[], home: string): Map<string, string> {
  const roots = ['projects', 'src', 'code', 'work'].map(d => join(home, d)).filter(isDir)
  const repos = [...new Set(known.map(repoRootOf).filter((d): d is string => Boolean(d)))]
  const beside = [...new Set(repos.map(d => dirname(d)))].filter(d => d !== home && d !== '/')
  const all = [...new Set([...repos, ...roots.flatMap(r => reposUnder(r)), ...beside.flatMap(d => reposUnder(d, 1))])]
  const map = new Map<string, string>()
  for (const dir of all) {
    const config = gitConfigOf(dir)
    const text = config && readText(config)
    if (!text) continue
    for (const url of remotesIn(text)) {
      const key = remoteKey(url)
      if (key && !map.has(key)) map.set(key, dir)
    }
  }
  return map
}

export { reposUnder }
