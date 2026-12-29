import { lstatSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import { joinPath } from './contract.ts'
import { logger } from './log.ts'

const LOG = logger('approval_guard')

export const isOsError = (e: unknown): boolean => /^E[A-Z0-9]+$/.test(codeOf(e))
export const hasCode = (e: unknown): boolean => codeOf(e) !== ''

function codeOf(e: unknown): string {
  const code = typeof e === 'object' && e !== null && 'code' in e ? e.code : undefined
  return typeof code === 'string' ? code : ''
}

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

export function split(p: string): [string, string] {
  const i = p.lastIndexOf('/') + 1
  let head = p.slice(0, i)
  const tail = p.slice(i)
  if (head && head !== '/'.repeat(head.length)) head = head.replace(/\/+$/, '')
  return [head, tail]
}

const partsOf = (p: string): string[] => p.split('/').filter(x => x !== '' && x !== '.')

export const pyName = (p: string): string => partsOf(p).at(-1) ?? ''

export function parentName(p: string): string {
  const parts = partsOf(p)
  return parts.length >= 2 ? parts[parts.length - 2] : ''
}

export function parentOf(p: string): string {
  const i = p.lastIndexOf('/')
  return i <= 0 ? '/' : p.slice(0, i)
}

function purePath(p: string): string {
  const root = p.startsWith('//') && !p.startsWith('///') ? '//' : p.startsWith('/') ? '/' : ''
  const joined = root + partsOf(p).join('/')
  return joined || '.'
}

let passwd: Map<string, string> | undefined

function homeOf(user: string): string | undefined {
  if (!passwd) {
    passwd = new Map()
    let text = ''
    try {
      text = readFileSync('/etc/passwd', 'utf8')
    } catch (err) {
      LOG.warn('user list unreadable', { path: '/etc/passwd', err })
    }
    for (const line of text.split('\n')) {
      const fields = line.split(':')
      if (fields.length >= 6 && !passwd.has(fields[0])) passwd.set(fields[0], fields[5])
    }
  }
  return passwd.get(user)
}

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

export function pathExpanduser(raw: string): string {
  const parts = partsOf(raw)
  if (raw.startsWith('/') || !parts.length || !parts[0].startsWith('~')) return purePath(raw)
  const home = expanduser(parts[0])
  if (home.startsWith('~')) throw new Error('Could not determine home directory.')
  return purePath([home, ...parts.slice(1)].join('/'))
}

let resolved: Map<string, string> | null = null

export function resolvingOnce<T>(work: () => T): T {
  if (resolved) return work()
  resolved = new Map()
  try {
    return work()
  } finally {
    resolved = null
  }
}

export function realpath(filename: string): string {
  const known = resolved?.get(filename)
  if (known !== undefined) return known
  const path = followed(filename)
  resolved?.set(filename, path)
  return path
}

function followed(filename: string): string {
  const rest: (string | null)[] = filename.split('/').reverse()
  let count = rest.length
  let path = filename.startsWith('/') ? '/' : process.cwd()
  const seen = new Map<string, string | null>()
  let missing = ''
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
      if (path.length < missing.length) missing = ''
      continue
    }
    const next = path === '/' ? path + name : `${path}/${name}`
    if (missing) {
      path = next
      continue
    }
    let target: string | null = null
    let isThere = false
    try {
      const found = lstatSync(next)
      isThere = true
      if (!found.isSymbolicLink()) {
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
      if (!isThere) missing = next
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

export const resolve = (p: string): string => realpath(p)

function unchecked(path: string, err: unknown): void {
  if (!['ENOENT', 'ENOTDIR'].includes(codeOf(err))) LOG.debug('path not checked', { path, err: codeOf(err) || String(err) })
}

export function lexists(p: string): boolean {
  try {
    lstatSync(p)
    return true
  } catch (e) {
    unchecked(p, e)
    return false
  }
}

export function isdir(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch (e) {
    unchecked(p, e)
    return false
  }
}

export function here(): string {
  try {
    return process.cwd()
  } catch (e) {
    if (codeOf(e) !== 'ENOENT') throw e
    return '/'
  }
}

export { joinPath }
