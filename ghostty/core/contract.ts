// The folders, files and tmux sockets the hub's Node, Python and shell parts
// share, from contract.json: each part reads that file rather than spelling
// the names out, and tests/contract/shared-paths.test.mjs holds every reader
// to it. Imports nothing of the hub's, so any module can use it.

import { homedir } from 'node:os'
import { join } from 'node:path'
import contract from './contract.json' with { type: 'json' }

type Env = Record<string, string | undefined>
export type DirName = keyof typeof contract.dirs
export type FileName = keyof typeof contract.files
export type SocketName = keyof typeof contract.sockets

const home = (env: Env): string => env.HOME || homedir()
const tilde = (p: string, env: Env): string => (p.startsWith('~/') ? join(home(env), p.slice(2)) : p)

// A folder: the XDG base its env names (else its fallback), then its name.
export function dir(name: DirName, env: Env = process.env): string {
  const d = contract.dirs[name]
  return join(env[d.env] || tilde(d.fallback, env), d.name)
}

// A file or folder in one of those, unless its override env names another.
export function file(name: FileName, env: Env = process.env): string {
  const f: { dir: DirName; path: string; override?: string } = contract.files[name] as never
  return (f.override && env[f.override]) || join(dir(f.dir, env), f.path)
}

export function socket(name: SocketName, env: Env = process.env): string {
  const s = contract.sockets[name]
  return env[s.env] || s.default
}

export { contract }

// bin/lib/contract.sh, which the shell sources instead of reading this JSON:
// sourcing it runs no other program. `node core/contract.ts sh` prints it;
// tests/contract/shared-paths.test.mjs fails when the file is out of date.
export function shellLines(): string {
  const v = (name: string) => `AH_${name.replace(/[A-Z]/g, c => `_${c}`).toUpperCase()}`
  const base = (d: { env: string; fallback: string }) => `\${${d.env}:-${d.fallback.replace(/^~/, '$HOME')}}`
  const lines = ['# shellcheck shell=bash', '# Made from core/contract.json by `node core/contract.ts sh`; edit that, not this.', '# shellcheck disable=SC2034']
  for (const [name, d] of Object.entries(contract.dirs)) lines.push(`${v(name)}=${base(d)}/${d.name}`)
  for (const [name, f] of Object.entries(contract.files) as [string, { dir: string; path: string; override?: string }][]) {
    const at = `$${v(f.dir)}/${f.path}`
    lines.push(`${v(name)}=${f.override ? `\${${f.override}:-${at}}` : at}`)
  }
  for (const [name, s] of Object.entries(contract.sockets)) lines.push(`${v(`${name}Socket`)}=\${${s.env}:-${s.default}}`)
  return `${lines.join('\n')}\n`
}

if (import.meta.main && process.argv[2] === 'sh') process.stdout.write(shellLines())
