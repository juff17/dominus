import { homedir } from 'node:os'
import { join } from 'node:path'
import contract from './contract.json' with { type: 'json' }

type Env = Record<string, string | undefined>
export type DirName = keyof typeof contract.dirs
export type FileName = keyof typeof contract.files
export type SocketName = keyof typeof contract.sockets

const home = (env: Env): string => env.HOME || homedir()
const tilde = (p: string, env: Env): string => (p.startsWith('~/') ? join(home(env), p.slice(2)) : p)

export function dir(name: DirName, env: Env = process.env): string {
  const d = contract.dirs[name]
  return join(env[d.env] || tilde(d.fallback, env), d.name)
}

export function file(name: FileName, env: Env = process.env): string {
  const f: { dir: DirName; path: string; override?: string } = contract.files[name] as never
  return (f.override && env[f.override]) || join(dir(f.dir, env), f.path)
}

export function socket(name: SocketName, env: Env = process.env): string {
  const s = contract.sockets[name]
  return env[s.env] || s.default
}

export function port(name: keyof typeof contract.ports, env: Env = process.env): number {
  const p = contract.ports[name]
  const given = env[p.env]
  return given !== undefined && /^\d{1,5}$/.test(given) && Number(given) < 65_536 ? Number(given) : p.default
}

export { contract }

export function shellLines(): string {
  const v = (name: string) => `AH_${name.replace(/[A-Z]/g, c => `_${c}`).toUpperCase()}`
  const base = (d: { env: string; fallback: string }) => `\${${d.env}:-${d.fallback.replace(/^~/, '$HOME')}}`
  const lines = ['# shellcheck shell=bash', '# shellcheck disable=SC2034']
  for (const [name, d] of Object.entries(contract.dirs)) lines.push(`${v(name)}=${base(d)}/${d.name}`)
  for (const [name, f] of Object.entries(contract.files) as [string, { dir: string; path: string; override?: string }][]) {
    const at = `$${v(f.dir)}/${f.path}`
    lines.push(`${v(name)}=${f.override ? `\${${f.override}:-${at}}` : at}`)
  }
  for (const [name, s] of Object.entries(contract.sockets)) lines.push(`${v(`${name}Socket`)}=\${${s.env}:-${s.default}}`)
  return `${lines.join('\n')}\n`
}

if (import.meta.main && process.argv[2] === 'sh') process.stdout.write(shellLines())
