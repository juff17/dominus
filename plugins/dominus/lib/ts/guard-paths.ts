import { fnmatchcase, iglob } from './fnmatch.ts'
import { type At, ASSIGNMENT, LOG, hasSpace } from './guard-words.ts'
import { expanduser, hasCode, joinPath, normpath, parentOf, pyName, realpath } from './pypath.ts'

const MAX_PATH = 4096
const GLOB = /[*?[]/
const BRACE = /\{([^{}]*,[^{}]*)\}/
const BRACE_ALL = /\{([^{}]*,[^{}]*)\}/g
const SEQUENCE = /\{(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])\}/
const SEQUENCE_ALL = /\{(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])\}/g
const POSIX_CLASS = /\[:(\w+):\]|\[[=.](.)[=.]\]/g
const CLASS_SET = new Map([
  ['alpha', 'a-zA-Z'],
  ['digit', '0-9'],
  ['alnum', 'a-zA-Z0-9'],
  ['lower', 'a-z'],
  ['upper', 'A-Z'],
  ['xdigit', '0-9a-fA-F'],
  ['space', ' \t\n'],
  ['blank', ' \t'],
  ['punct', '"-.:-@{-~!'],
  ['word', 'a-zA-Z0-9_'],
])
const PRINTABLE = ' -~'
const VARIABLE = /\$\{([A-Za-z_]\w*)(?:(:?)[-=]([^}]*))?\}|\$([A-Za-z_]\w*)/g
const DISTINCT = new Set(['api.token', 'mcp.token', 'api.sock', 'api-tokens.json'])
const SHARED = new Set(['/', '/tmp', '/var/tmp', '/private/tmp', '/run', '/run/user'])
export function expandVars(word: string, env?: Map<string, string>): string {
  const look = (name: string): string | undefined => {
    if (env?.has(name)) return env.get(name)
    if (name === 'UID') return String(process.getuid?.() ?? '')
    if (name === 'EUID') return String(process.geteuid?.() ?? '')
    return Object.hasOwn(process.env, name) ? process.env[name] : undefined
  }
  const out = word.replace(VARIABLE, (whole: string, braced?: string, colon?: string, fallback?: string, bare?: string) => {
    const value = look(braced ?? bare ?? '')
    if (braced !== undefined && fallback !== undefined) {
      const unset = value === undefined || (colon === ':' && value === '')
      return unset ? fallback : value
    }
    return value === undefined ? whole : value
  })
  return expanduser(out)
}

export function pathOf(word0: string, cwd: At): string | null {
  let word = word0
  if (word.includes('=') && (word.startsWith('-') || ASSIGNMENT.test(word) || /^\w+=/.test(word))) word = word.slice(word.indexOf('=') + 1)
  const w = expandVars(word, cwd.env)
  if (!w || w.includes('\n') || w.includes('\0')) return null
  return normpath(joinPath(cwd.path, w))
}

function braces(word: string, most = 64): string[] {
  const done: string[] = []
  const todo = [word]
  while (todo.length) {
    const w = todo.pop() as string
    const seq = SEQUENCE.exec(w)
    const m = seq ?? BRACE.exec(w)
    if (!m) {
      done.push(w)
      continue
    }
    let parts: string[]
    if (seq) {
      const a = seq[1]
      const b = seq[2]
      if (/^-?\d+$/.test(a) && /^-?\d+$/.test(b)) {
        let lo = BigInt(a)
        let hi = BigInt(b)
        if (lo > hi) [lo, hi] = [hi, lo]
        const cap = lo + BigInt(most)
        let top = hi
        if (cap < hi) top = cap
        parts = []
        for (let k = lo; k <= top; k++) parts.push(String(k))
      } else if (/^[A-Za-z]$/.test(a) && /^[A-Za-z]$/.test(b)) {
        const x = a.charCodeAt(0)
        const y = b.charCodeAt(0)
        parts = []
        for (let k = Math.min(x, y); k <= Math.max(x, y); k++) parts.push(String.fromCharCode(k))
      } else parts = ['*']
    } else parts = m[1].split(',')
    if (done.length + todo.length + parts.length > most) {
      done.push(w.replace(SEQUENCE_ALL, '*').replace(BRACE_ALL, '*'))
      continue
    }
    for (const part of parts) todo.push(w.slice(0, m.index) + part + w.slice(m.index + m[0].length))
  }
  return done
}

function componentMatch(pats0: string[], parts: string[]): boolean {
  const pats: string[] = []
  for (const p of pats0) if (!(p === '**' && pats.at(-1) === '**')) pats.push(p)
  const memo = new Map<number, boolean>()
  const match = (a: number, b: number): boolean => {
    if (a === pats.length) return b === parts.length
    const key = a * (parts.length + 1) + b
    const known = memo.get(key)
    if (known !== undefined) return known
    const pat = pats[a]
    let found = false
    if (pat === '**') {
      for (let k = b; k <= parts.length && !found; k++) found = match(a + 1, k)
    } else if (b < parts.length) {
      const part = parts[b]
      found = !(part.startsWith('.') && pat !== '' && '*?['.includes(pat[0])) && fnmatchcase(part, pat) && match(a + 1, b + 1)
    }
    memo.set(key, found)
    return found
  }
  return match(0, 0)
}

function pattern(p: string): string {
  return p
    .replace(POSIX_CLASS, (_m: string, name?: string, ch?: string) => (ch !== undefined ? ch : (CLASS_SET.get(name ?? '') ?? PRINTABLE)))
    .replaceAll('[^', '[!')
}

function globHits(raw: string, files: string[]): boolean {
  const pat = pattern(raw)
  const pats = pat.split('/')
  if (files.some(f => componentMatch(pats, f.split('/')))) return true
  if (pats.slice(0, -1).filter(p => GLOB.test(p)).length > 1) return false
  try {
    const names = new Set(files)
    let seen = 0
    for (const m of iglob(pat)) {
      if (names.has(realpath(m))) return true
      if (++seen >= 2000) break
    }
    return false
  } catch (e) {
    if (!hasCode(e)) throw e
    LOG.debug('glob unreadable', { err: e })
    return false
  }
}

function tailHits(p: string, files: string[]): boolean {
  const parts = p.split('/')
  let last = -1
  parts.forEach((x, k) => {
    if (x.includes('$')) last = k
  })
  const tail = parts.slice(last + 1).map(pattern)
  const literal = tail.some(x => !GLOB.test(x))
  for (const f of files) {
    const need = DISTINCT.has(pyName(f)) ? 1 : 2
    const fparts = f.split('/')
    if (literal && need <= tail.length && tail.length <= fparts.length && componentMatch(tail, fparts.slice(-tail.length))) return true
  }
  return false
}

export function hits(word: string, cwd: At, files: string[]): boolean {
  if (!files.length) return false
  const names = new Set(files)
  const plain = word.length > MAX_PATH || hasSpace(word)
  for (const w of plain ? [word] : braces(word)) {
    const p = pathOf(w, cwd)
    if (!p) continue
    if (p.includes('$') && !plain) {
      if (tailHits(p, files)) return true
      continue
    }
    if (GLOB.test(p) && !plain) {
      if (globHits(p, files)) return true
      continue
    }
    if (names.has(p)) return true
    try {
      if (names.has(realpath(p))) return true
    } catch (e) {
      if (!hasCode(e)) throw e
      LOG.debug('path unresolvable', { err: e })
    }
  }
  return false
}

export function folders(files: string[], above: boolean): Set<string> {
  const out = new Set(files.map(parentOf))
  if (above) for (const f of files) out.add(parentOf(parentOf(f)))
  return new Set([...out].filter(d => !SHARED.has(d) && !SHARED.has(realpath(d))))
}

export function near(word: string, cwd: At, files: string[], above = true): boolean {
  if (word.length > MAX_PATH || hasSpace(word)) return false
  const dirs = folders(files, above)
  const p = pathOf(word, cwd)
  if (!p || p.includes('$') || GLOB.test(p)) return false
  try {
    return dirs.has(p.replace(/\/+$/, '')) || dirs.has(realpath(p))
  } catch (e) {
    if (!hasCode(e)) throw e
    LOG.debug('path unresolvable', { err: e })
    return false
  }
}
