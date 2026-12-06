// The watchers' command lines, read as Python's argparse reads them: long
// options by any unique prefix (--sess for --session), `--x=v` and
// `-Cpath`, and a mistake told on stderr as "<prog>: error: ..." with exit
// code 2.

import { pyRepr } from './py.ts'

export type Opt = {
  // Every spelling, the long one last: ['-n', '--namespace'].
  flags: string[]
  dest: string
  kind?: 'value' | 'flag' | 'append'
  int?: boolean
  choices?: readonly string[]
  required?: boolean
  dflt?: unknown
  metavar?: string
  help?: string
}
export type Positional = { dest: string; many?: boolean; help?: string }
export type Spec = {
  prog: string
  options: Opt[]
  positionals: Positional[]
  // At most one of each group, and one at least when `required`.
  exclusive?: { dests: string[]; required: boolean }[]
  description?: string
}
export type Parsed = Record<string, unknown>

// What an argparse error ends with: stderr's text and exit code 2. The
// caller prints it, so a test can read it.
export class Usage extends Error {
  readonly code: number
  readonly text: string
  readonly stdout: boolean
  constructor(text: string, code = 2, stdout = false) {
    super(text)
    this.name = 'Usage'
    this.code = code
    this.text = text
    this.stdout = stdout
  }
}

const shown = (o: Opt): string => o.flags.join('/')
const longest = (o: Opt): string => o.flags[o.flags.length - 1]
const metavarOf = (o: Opt): string => o.metavar ?? (o.choices ? `{${o.choices.join(',')}}` : o.dest.toUpperCase())

export function usage(spec: Spec): string {
  const parts = ['[-h]']
  for (const o of spec.options) {
    const flag = o.flags[0]
    const text = o.kind === 'flag' ? flag : `${flag} ${metavarOf(o)}`
    parts.push(o.required ? text : `[${text}]`)
  }
  for (const p of spec.positionals) parts.push(p.many ? `${p.dest} [${p.dest} ...]` : p.dest)
  return `usage: ${spec.prog} ${parts.join(' ')}`
}

export function help(spec: Spec): string {
  const lines = [usage(spec), '']
  if (spec.description) lines.push(spec.description, '')
  if (spec.positionals.length) {
    lines.push('positional arguments:')
    for (const p of spec.positionals) lines.push(`  ${p.dest.padEnd(20)} ${p.help ?? ''}`.trimEnd())
    lines.push('')
  }
  lines.push('options:', '  -h, --help            show this help message and exit')
  for (const o of spec.options) {
    const left = o.kind === 'flag' ? o.flags.join(', ') : o.flags.map(f => `${f} ${metavarOf(o)}`).join(', ')
    lines.push(`  ${left.padEnd(20)} ${o.help ?? ''}`.trimEnd())
  }
  return `${lines.join('\n')}\n`
}

// The error argparse would print for this spec, as a Usage to throw.
export const fail = (spec: Spec, message: string): Usage => new Usage(`${usage(spec)}\n${spec.prog}: error: ${message}\n`)

// Python's int(): surrounding whitespace, a sign and _ between digits.
function pyInt(text: string): number | null {
  const s = text.trim()
  if (!/^[+-]?\d+(?:_\d+)*$/.test(s)) return null
  return Number(s.replace(/_/g, ''))
}

// A word that reads as an option rather than a value: a dash and more,
// unless it's a negative number.
const looksLikeOption = (a: string): boolean => a.startsWith('-') && a !== '-' && !/^-\d+$|^-\d*\.\d+$/.test(a)

function findLong(spec: Spec, name: string): Opt {
  const exact = spec.options.find(o => o.flags.includes(name))
  if (exact) return exact
  const matches = spec.options.filter(o => o.flags.some(f => f.startsWith('--') && f.startsWith(name)))
  if (name === '--help'.slice(0, name.length) && name.length > 2) throw new Usage(help(spec), 0, true)
  if (matches.length === 1) return matches[0]
  if (matches.length > 1) throw fail(spec, `ambiguous option: ${name} could match ${matches.map(longest).join(', ')}`)
  throw fail(spec, `unrecognized arguments: ${name}`)
}

// Parses argv, or throws a Usage: an error (code 2, for stderr) or the
// help (code 0, for stdout).
export function parse(spec: Spec, argv: readonly string[]): Parsed {
  const out: Parsed = {}
  for (const o of spec.options) out[o.dest] = o.kind === 'flag' ? false : o.kind === 'append' ? (o.dflt === undefined ? null : o.dflt) : (o.dflt ?? null)
  for (const p of spec.positionals) out[p.dest] = null
  const seen = new Set<Opt>()
  const words: string[] = []
  const unknown: string[] = []
  let rest = false

  const take = (o: Opt, value: string | undefined, next: () => string | undefined) => {
    seen.add(o)
    if (o.kind === 'flag') {
      if (value !== undefined) throw fail(spec, `argument ${shown(o)}: ignored explicit argument ${pyRepr(value)}`)
      out[o.dest] = true
      return
    }
    const v = value ?? next()
    if (v === undefined) throw fail(spec, `argument ${shown(o)}: expected one argument`)
    let typed: unknown = v
    if (o.int) {
      const n = pyInt(v)
      if (n === null) throw fail(spec, `argument ${shown(o)}: invalid int value: ${pyRepr(v)}`)
      typed = n
    }
    if (o.choices && !o.choices.includes(v)) throw fail(spec, `argument ${shown(o)}: invalid choice: ${pyRepr(v)} (choose from ${o.choices.map(c => pyRepr(c)).join(', ')})`)
    if (o.kind === 'append') out[o.dest] = [...((out[o.dest] as unknown[] | null) ?? []), typed]
    else out[o.dest] = typed
  }

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = (): string | undefined => {
      const n = argv[i + 1]
      if (n === undefined || looksLikeOption(n)) return undefined
      i++
      return n
    }
    if (rest || !looksLikeOption(a)) {
      words.push(a)
      continue
    }
    if (a === '--') {
      rest = true
      continue
    }
    if (a === '-h' || a === '--help') throw new Usage(help(spec), 0, true)
    if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      const name = eq < 0 ? a : a.slice(0, eq)
      take(findLong(spec, name), eq < 0 ? undefined : a.slice(eq + 1), next)
      continue
    }
    const short = spec.options.find(o => o.flags.includes(a.slice(0, 2)))
    if (!short) {
      unknown.push(a)
      continue
    }
    take(short, a.length > 2 ? a.slice(2).replace(/^=/, '') : undefined, next)
  }

  // Positionals in order. A `many` one takes the first run of them.
  let w = 0
  for (const p of spec.positionals) {
    if (p.many) {
      const run: string[] = []
      while (w < words.length) run.push(words[w++])
      if (run.length) out[p.dest] = run
    } else if (w < words.length) out[p.dest] = words[w++]
  }
  unknown.push(...words.slice(w))

  const missing = [
    ...spec.positionals.filter(p => out[p.dest] === null).map(p => p.dest),
    ...spec.options.filter(o => o.required && !seen.has(o)).map(shown),
  ]
  if (missing.length) throw fail(spec, `the following arguments are required: ${missing.join(', ')}`)
  for (const g of spec.exclusive ?? []) {
    const given = spec.options.filter(o => g.dests.includes(o.dest) && seen.has(o))
    if (given.length > 1) throw fail(spec, `argument ${shown(given[1])}: not allowed with argument ${shown(given[0])}`)
    if (g.required && !given.length) {
      const names = spec.options.filter(o => g.dests.includes(o.dest)).map(shown)
      throw fail(spec, `one of the arguments ${names.join(' ')} is required`)
    }
  }
  if (unknown.length) throw fail(spec, `unrecognized arguments: ${unknown.join(' ')}`)
  return out
}
