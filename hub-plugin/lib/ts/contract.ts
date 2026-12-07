// The folders and files the hub's parts share, from lib/contract.json: a copy
// of backend/core/contract.json, since Claude Code runs this plugin from a
// copy of its own folder, which can't import backend/.
// tests/contract/shared-paths.test.mjs holds the copy to the original.
//
// Paths are joined as Python's os.path.join does, without collapsing `..`:
// the approval guard resolves them through links afterwards, and a `..`
// taken away first would resolve to another place than dominusd's.

import { homedir } from 'node:os'
import contract from '../contract.json' with { type: 'json' }

export type Env = Record<string, string | undefined>
export type DirName = keyof typeof contract.dirs
export type FileName = keyof typeof contract.files

type FileEntry = { dir: DirName; path: string; override?: string }

// os.path.join for two parts: an absolute second part replaces the first.
export function joinPath(a: string, b: string): string {
  if (b.startsWith('/')) return b
  if (a === '' || a.endsWith('/')) return a + b
  return `${a}/${b}`
}

const home = (env: Env): string => env.HOME || homedir()

// A folder: the XDG base its env names (else its fallback), then its name.
export function dir(name: DirName, env: Env = process.env): string {
  const d = contract.dirs[name]
  // A function, so a $ in HOME is never read as a replacement pattern.
  const base = env[d.env] || d.fallback.replace('~', () => home(env))
  return joinPath(base, d.name)
}

// A file or folder in one of those, unless its override env names another.
export function file(name: FileName, env: Env = process.env): string {
  const f = fileEntry(name)
  const moved = f.override ? env[f.override] : undefined
  if (moved) return moved
  return joinPath(dir(f.dir, env), f.path)
}

export function fileEntry(name: FileName): FileEntry {
  return contract.files[name] as FileEntry
}
