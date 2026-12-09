import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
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
    } catch {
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
