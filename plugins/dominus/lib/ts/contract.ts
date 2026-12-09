import { homedir } from 'node:os'
import contract from '../contract.json' with { type: 'json' }

export type Env = Record<string, string | undefined>
export type DirName = keyof typeof contract.dirs
export type FileName = keyof typeof contract.files

type FileEntry = { dir: DirName; path: string; override?: string }

export function joinPath(a: string, b: string): string {
  if (b.startsWith('/')) return b
  if (a === '' || a.endsWith('/')) return a + b
  return `${a}/${b}`
}

const home = (env: Env): string => env.HOME || homedir()

export function dir(name: DirName, env: Env = process.env): string {
  const d = contract.dirs[name]
  const base = env[d.env] || d.fallback.replace('~', () => home(env))
  return joinPath(base, d.name)
}

export function file(name: FileName, env: Env = process.env): string {
  const f = fileEntry(name)
  const moved = f.override ? env[f.override] : undefined
  if (moved) return moved
  return joinPath(dir(f.dir, env), f.path)
}

export function fileEntry(name: FileName): FileEntry {
  return contract.files[name] as FileEntry
}
