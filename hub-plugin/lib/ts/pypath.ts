// Path handling as Python's os.path and pathlib do it. The approval guard's
// decisions depend on these exact behaviours: normpath keeps a leading //,
// realpath resolves what exists and keeps the rest, a Path's name ignores a
// trailing slash. Node's own path and fs functions differ on each, so they
// are spelled out here.

import { lstatSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import { joinPath } from './contract.ts'

// A failure Python raises as OSError: one from the system, with an errno
// code. Node's own argument errors (a NUL in a path) are ValueError there.
export const isOsError = (e: unknown): boolean => /^E[A-Z0-9]+$/.test(codeOf(e))
// OSError or ValueError: any failure that carries a code.
export const hasCode = (e: unknown): boolean => codeOf(e) !== ''

function codeOf(e: unknown): string {
  const code = typeof e === 'object' && e !== null && 'code' in e ? e.code : undefined
  return typeof code === 'string' ? code : ''
}

// os.path.normpath.
export function normpath(p: string): string {
  if (p === '') return '.'
  const initial = p.startsWith('/') ? (p.startsWith('//') && !p.startsWith('///') ? 2 : 1) : 0
  const out: string[] = []
  for (const c of p.split('/')) {
    if (c === '' || c === '.') continue
    if (c !== '..' || (!initial && !out.length) || out.at(-1) === '..') out.push(c)
    else if (out.length) out.pop()
  }
  const joined = '/'.repeat(initial) + out.join('/')
  return joined || '.'
}

// os.path.split.
export function split(p: string): [string, string] {
  const i = p.lastIndexOf('/') + 1
  let head = p.slice(0, i)
  const tail = p.slice(i)
  if (head && head !== '/'.repeat(head.length)) head = head.replace(/\/+$/, '')
  return [head, tail]
}

// The parts a pathlib Path keeps: empty parts and . dropped, .. kept.
const partsOf = (p: string): string[] => p.split('/').filter(x => x !== '' && x !== '.')

// Path(p).name.
export const pyName = (p: string): string => partsOf(p).at(-1) ?? ''

// Path(p).parent.name.
export function parentName(p: string): string {
  const parts = partsOf(p)
  return parts.length >= 2 ? parts[parts.length - 2] : ''
}

// str(Path(p)) for an absolute, resolved path: its folder.
export function parentOf(p: string): string {
  const i = p.lastIndexOf('/')
  return i <= 0 ? '/' : p.slice(0, i)
}

// str(Path(p)): the path with empty parts and . taken out.
export function purePath(p: string): string {
  const root = p.startsWith('//') && !p.startsWith('///') ? '//' : p.startsWith('/') ? '/' : ''
  const joined = root + partsOf(p).join('/')
  return joined || '.'
}

let passwd: Map<string, string> | undefined

// A user's home from /etc/passwd, as pwd.getpwnam finds it.
function homeOf(user: string): string | undefined {
  if (!passwd) {
    passwd = new Map()
    let text = ''
    try {
      text = readFileSync('/etc/passwd', 'utf8')
    } catch {
      // No passwd file: no other user's home can be told, so ~user stays as written.
    }
    for (const line of text.split('\n')) {
      const fields = line.split(':')
      if (fields.length >= 6 && !passwd.has(fields[0])) passwd.set(fields[0], fields[5])
    }
  }
  return passwd.get(user)
}

// os.path.expanduser.
export function expanduser(path: string): string {
  if (!path.startsWith('~')) return path
  let i = path.indexOf('/', 1)
  if (i < 0) i = path.length
  let userhome: string | undefined
  if (i === 1) userhome = process.env.HOME !== undefined ? process.env.HOME : userInfo().homedir
  else userhome = homeOf(path.slice(1, i))
  if (userhome === undefined) return path
  userhome = userhome.replace(/\/+$/, '')
  return userhome + path.slice(i) || '/'
}

// Path(p).expanduser(), as a pure path: only a leading ~ part is expanded,
// and one naming no known user is an error, as pathlib raises it.
export function pathExpanduser(raw: string): string {
  const parts = partsOf(raw)
  if (raw.startsWith('/') || !parts.length || !parts[0].startsWith('~')) return purePath(raw)
  const home = expanduser(parts[0])
  if (home.startsWith('~')) throw new Error('Could not determine home directory.')
  return purePath([home, ...parts.slice(1)].join('/'))
}

// os.path.realpath, not strict, as Python 3.13 does it: links that exist are
// followed, what doesn't exist is kept as written, and a loop stops where
// it starts.
export function realpath(filename: string): string {
  const rest: (string | null)[] = filename.split('/').reverse()
  let count = rest.length
  let path = filename.startsWith('/') ? '/' : process.cwd()
  const seen = new Map<string, string | null>()
  while (count) {
    const name = rest.pop()
    if (name === undefined) break
    if (name === null) {
      seen.set(rest.pop() as string, path)
      continue
    }
    count -= 1
    if (!name || name === '.') continue
    if (name === '..') {
      path = path.slice(0, path.lastIndexOf('/')) || '/'
      continue
    }
    const next = path === '/' ? path + name : `${path}/${name}`
    let target: string | null = null
    try {
      if (!lstatSync(next).isSymbolicLink()) {
        path = next
        continue
      }
      if (seen.has(next)) {
        path = seen.get(next) ?? next
        continue
      }
      target = readlinkSync(next, 'utf8')
    } catch (e) {
      if (!isOsError(e)) throw e
    }
    if (target === null) {
      path = next
      continue
    }
    if (target.startsWith('/')) path = '/'
    seen.set(next, null)
    rest.push(next, null)
    const parts = target.split('/')
    for (let k = parts.length - 1; k >= 0; k--) rest.push(parts[k])
    count += parts.length
  }
  return path
}

// Path(p).resolve(): realpath, relative to this process's folder.
export const resolve = (p: string): string => realpath(p)

// os.path.lexists.
export function lexists(p: string): boolean {
  try {
    lstatSync(p)
    return true
  } catch {
    return false
  }
}

// os.path.isdir, following links.
export function isdir(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

// This process's folder; / when it was removed under it (a worktree gone),
// which would otherwise deny every command as unreadable.
export function here(): string {
  try {
    return process.cwd()
  } catch (e) {
    if (codeOf(e) !== 'ENOENT') throw e
    return '/'
  }
}

export { joinPath }
