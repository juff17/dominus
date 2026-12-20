import { ShlexError, shlexSplit } from './bash.ts'
import { logger } from './log.ts'
import { pyName } from './pypath.ts'

export const LOG = logger('approval_guard')

export const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'busybox'])
export const PYTHON = /^(?:python(?:\d+(?:\.\d+)?)?|pypy3?)(?=\n?$)/
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/
export const RESERVED = new Set(['!', '{', '}', 'if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'coproc'])
const WRAPPERS = new Map<string, Set<string>>([
  ['env', new Set(['-u', '--unset', '-C', '--chdir'])],
  ['command', new Set()],
  ['builtin', new Set()],
  ['exec', new Set(['-a'])],
  ['nohup', new Set()],
  ['setsid', new Set()],
  ['noglob', new Set()],
  ['time', new Set(['-f', '--format', '-o', '--output'])],
  ['nice', new Set(['-n', '--adjustment'])],
  ['timeout', new Set(['-s', '--signal', '-k', '--kill-after'])],
  ['stdbuf', new Set(['-i', '-o', '-e'])],
  ['sudo', new Set(['-u', '--user', '-g', '--group', '-C', '-D', '-h', '-p', '-U', '-r', '-t', '-T'])],
  ['doas', new Set(['-u', '-C'])],
  [
    'xargs',
    new Set([
      '-I', '-i', '-n', '-L', '-l', '-P', '-d', '-E', '-e', '-s', '-a', '--max-args', '--max-procs', '--delimiter',
      '--arg-file', '--replace', '--max-lines', '--max-chars', '--eof',
    ]),
  ],
])
export type At = { path: string; env: Map<string, string> }
export const at = (path: string, like?: At): At => ({ path, env: like ? like.env : new Map() })

const SPACE = /[\t\n\v\f\r \x1c-\x1f\x85\xa0  - \u2028\u2029  　]/
export const hasSpace = (w: string): boolean => SPACE.test(w)

export const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')

export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false
  if (Array.isArray(v)) return v.length > 0
  if (typeof v === 'object') return Object.keys(v).length > 0
  return true
}

export const isDict = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function dictOr(v: unknown): Record<string, unknown> {
  if (!truthy(v)) return {}
  if (isDict(v)) return v
  throw new TypeError('tool_input is not an object')
}

export const get = (d: Record<string, unknown>, key: string): unknown => (Object.hasOwn(d, key) ? d[key] : undefined)

export function unwrap(words: string[]): string[] {
  let i = 0
  while (i < words.length) {
    const word = words[i]
    if (RESERVED.has(word) || ASSIGNMENT.test(word)) {
      i += 1
      continue
    }
    const name = pyName(word)
    const options = WRAPPERS.get(name)
    if (!options) break
    i += 1
    while (i < words.length && words[i].startsWith('-') && words[i] !== '-') {
      const option = words[i]
      i += 1
      if (option === '--') break
      if (name === 'env' && (option === '-S' || option === '--split-string' || option.startsWith('--split-string='))) {
        const eq = option.includes('=')
        const text = eq ? option.slice(option.indexOf('=') + 1) : i < words.length ? words[i] : ''
        const rest = words.slice(i + (eq ? 0 : 1))
        try {
          return unwrap([...shlexSplit(text), ...rest])
        } catch (e) {
          if (!(e instanceof ShlexError)) throw e
          return []
        }
      }
      if (options.has(option)) i += 1
    }
    if (name === 'timeout') i += 1
  }
  return words.slice(i)
}

export const feedsXargs = (words: string[]): boolean => words.slice(0, words.length - unwrap(words).length).some(w => pyName(w) === 'xargs')

export function fedWords(stdin: readonly string[]): string[] {
  return stdin.flatMap(text => {
    try {
      return shlexSplit(text)
    } catch (e) {
      if (!(e instanceof ShlexError)) throw e
      return text.split(/\s+/)
    }
  })
}

export const isOption = (arg: string): boolean => arg.length > 1 && (arg[0] === '-' || arg[0] === '+')

export function runsFrom(words: string[]): number | null {
  for (let k = 1; k < words.length; k++) {
    const n = pyName(words[k])
    if (PYTHON.test(n) || SHELLS.has(n) || n === 'eval') return k
  }
  return null
}
