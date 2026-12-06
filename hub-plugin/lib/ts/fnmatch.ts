// Python's fnmatch.fnmatchcase and glob.iglob, which the approval guard
// matches paths with. A pattern is matched by walking it rather than as a
// regular expression: a command's glob is the agent's to write, and a run of
// stars as a backtracking RegExp could stall the hook until Claude Code gave
// up on it and let the command through.

import { readdirSync } from 'node:fs'
import { isdir, isOsError, joinPath, lexists, split } from './pypath.ts'

type Token = { kind: 'star' } | { kind: 'any' } | { kind: 'char'; c: string } | { kind: 'set'; test: (cp: number) => boolean }

const cp = (c: string): number => c.codePointAt(0) ?? 0

// A bracket class as Python's fnmatch.translate reads it: ranges split at
// the hyphens it finds, a range whose ends are backwards dropped with its
// ends, a leading ! negating. `p` is the pattern's code points, the class
// between start and end (its closing bracket).
function setToken(p: string[], start: number, end: number): Token {
  let chunks: string[][]
  const stuff = p.slice(start, end)
  if (!stuff.includes('-')) chunks = [stuff]
  else {
    chunks = []
    let i = start
    let k = p[start] === '!' ? start + 2 : start + 1
    for (;;) {
      let found = -1
      for (let x = k; x < end; x++) {
        if (p[x] === '-') {
          found = x
          break
        }
      }
      if (found < 0) break
      chunks.push(p.slice(i, found))
      i = found + 1
      k = found + 3
    }
    const last = p.slice(i, end)
    if (last.length) chunks.push(last)
    else chunks[chunks.length - 1].push('-')
    for (let x = chunks.length - 1; x > 0; x--) {
      const left = chunks[x - 1]
      const right = chunks[x]
      // A class with an empty range is no pattern a command means: the guard denies.
      if (!left.length || !right.length) throw new Error('bracket class with an empty range')
      if (cp(left[left.length - 1]) > cp(right[0])) {
        chunks[x - 1] = [...left.slice(0, -1), ...right.slice(1)]
        chunks.splice(x, 1)
      }
    }
  }
  const size = chunks.reduce((n, c) => n + c.length, 0) + chunks.length - 1
  if (size === 0) return { kind: 'set', test: () => false }
  if (chunks.length === 1 && chunks[0].length === 1 && chunks[0][0] === '!') return { kind: 'any' }
  let negate = false
  if (chunks[0][0] === '!') {
    negate = true
    chunks[0] = chunks[0].slice(1)
  }
  const singles = new Set<number>()
  const ranges: [number, number][] = []
  for (let x = 0; x < chunks.length; x++) {
    const chunk = chunks[x]
    let from = 0
    let to = chunk.length
    if (x > 0) {
      const left = chunks[x - 1]
      // A hyphen after nothing (the class's start, or ^) is a hyphen.
      if (left.length) {
        ranges.push([cp(left[left.length - 1]), cp(chunk[0])])
        from = 1
      } else singles.add(cp('-'))
    }
    if (x < chunks.length - 1 && chunk.length) to -= 1
    for (let y = from; y < to; y++) singles.add(cp(chunk[y]))
  }
  return { kind: 'set', test: c => (singles.has(c) || ranges.some(([lo, hi]) => lo <= c && c <= hi)) !== negate }
}

function compile(pattern: string): Token[] {
  const p = Array.from(pattern)
  const n = p.length
  const out: Token[] = []
  let i = 0
  while (i < n) {
    const c = p[i]
    i += 1
    if (c === '*') {
      if (out.at(-1)?.kind !== 'star') out.push({ kind: 'star' })
    } else if (c === '?') out.push({ kind: 'any' })
    else if (c === '[') {
      let j = i
      if (j < n && p[j] === '!') j += 1
      if (j < n && p[j] === ']') j += 1
      while (j < n && p[j] !== ']') j += 1
      if (j >= n) out.push({ kind: 'char', c: '[' })
      else {
        out.push(setToken(p, i, j))
        i = j + 1
      }
    } else out.push({ kind: 'char', c })
  }
  return out
}

const compiled = new Map<string, Token[]>()

function tokens(pattern: string): Token[] {
  let t = compiled.get(pattern)
  if (!t) {
    if (compiled.size > 4096) compiled.clear()
    t = compile(pattern)
    compiled.set(pattern, t)
  }
  return t
}

const one = (t: Token, c: string): boolean =>
  t.kind === 'any' || (t.kind === 'char' && t.c === c) || (t.kind === 'set' && t.test(cp(c)))

// fnmatch.fnmatchcase: * and ? match any character, / and newlines too.
// Greedy with a return to the last star, so it never backtracks further.
export function fnmatchcase(name: string, pattern: string): boolean {
  const toks = tokens(pattern)
  const s = Array.from(name)
  let ti = 0
  let si = 0
  let starT = -1
  let starS = 0
  while (si < s.length) {
    const t = toks[ti]
    if (t !== undefined && t.kind === 'star') {
      starT = ti
      starS = si
      ti += 1
    } else if (t !== undefined && one(t, s[si])) {
      ti += 1
      si += 1
    } else if (starT >= 0) {
      ti = starT + 1
      starS += 1
      si = starS
    } else return false
  }
  while (ti < toks.length && toks[ti].kind === 'star') ti += 1
  return ti === toks.length
}

const MAGIC = /[*?[]/
const hasMagic = (s: string): boolean => MAGIC.test(s)

// The names in a folder (only folders, with dironly), or none when it can't
// be read, as glob's _iterdir.
function listdir(folder: string, dironly: boolean): string[] {
  try {
    const out: string[] = []
    for (const d of readdirSync(folder || '.', { withFileTypes: true })) {
      if (!dironly || d.isDirectory() || (d.isSymbolicLink() && isdir(joinPath(folder || '.', d.name)))) out.push(d.name)
    }
    return out
  } catch (e) {
    if (!isOsError(e)) throw e
    return []
  }
}

function glob1(folder: string, pattern: string, dironly: boolean): string[] {
  let names = listdir(folder, dironly)
  if (!pattern.startsWith('.')) names = names.filter(x => !x.startsWith('.'))
  return names.filter(x => fnmatchcase(x, pattern))
}

function glob0(folder: string, basename: string): string[] {
  if (basename) return lexists(joinPath(folder, basename)) ? [basename] : []
  return isdir(folder) ? [basename] : []
}

// glob.iglob(pathname), not recursive and without hidden files: ** is *.
export function* iglob(pathname: string, dironly = false): Generator<string> {
  const [dirname, basename] = split(pathname)
  if (!hasMagic(pathname)) {
    if (basename ? lexists(pathname) : isdir(dirname)) yield pathname
    return
  }
  if (!dirname) {
    yield* glob1('', basename, dironly)
    return
  }
  const dirs: Iterable<string> = dirname !== pathname && hasMagic(dirname) ? iglob(dirname, true) : [dirname]
  for (const d of dirs) {
    const names = hasMagic(basename) ? glob1(d, basename, dironly) : glob0(d, basename)
    for (const name of names) yield joinPath(d, name)
  }
}
