import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const ROOT = join(import.meta.dirname, '..')

const git = (...args: string[]): string => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000 })
const list = (out: string): string[] => out.split('\0').filter(Boolean)

export function trackedPaths(): string[] {
  return list(git('ls-files', '-z', '--cached', '--others', '--exclude-standard'))
}

export function trackedFiles(): Map<string, string> {
  const out = new Map<string, string>()
  for (const path of trackedPaths()) {
    const full = join(ROOT, path)
    if (existsSync(full) && lstatSync(full).isFile()) out.set(path, readFileSync(full, 'utf8'))
  }
  return out
}

export function changedFiles(base = 'origin/main'): string[] {
  const from = git('merge-base', 'HEAD', base).trim()
  return [...new Set([...list(git('diff', '--name-only', '-z', from)), ...list(git('ls-files', '-z', '--others', '--exclude-standard'))])].sort()
}
