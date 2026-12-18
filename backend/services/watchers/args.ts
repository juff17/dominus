export const LogsSource = { Docker: 'docker', K8s: 'k8s' } as const
export type LogsSource = (typeof LogsSource)[keyof typeof LogsSource]
export const OptKind = { Value: 'value', Flag: 'flag', Append: 'append' } as const
export type OptKind = (typeof OptKind)[keyof typeof OptKind]
export type Opt = {
  flags: string[]
  dest: string
  kind?: OptKind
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
  exclusive?: { dests: string[]; required: boolean }[]
  description?: string
}
export type Parsed = Record<string, unknown>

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
const metavarOf = (o: Opt): string => o.metavar ?? (o.choices ? `{${o.choices.join(',')}}` : o.dest.toUpperCase())

export function usage(spec: Spec): string {
  const parts = ['[-h]']
  for (const o of spec.options) {
    const flag = o.flags[0]
    const text = o.kind === OptKind.Flag ? flag : `${flag} ${metavarOf(o)}`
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
    const left = o.kind === OptKind.Flag ? o.flags.join(', ') : o.flags.map(f => `${f} ${metavarOf(o)}`).join(', ')
    lines.push(`  ${left.padEnd(20)} ${o.help ?? ''}`.trimEnd())
  }
  return `${lines.join('\n')}\n`
}

export const fail = (spec: Spec, message: string): Usage => new Usage(`${usage(spec)}\n${spec.prog}: error: ${message}\n`)

const integer = (text: string): number | null => (/^[+-]?\d+$/.test(text.trim()) ? Number(text.trim()) : null)

const looksLikeOption = (a: string): boolean => a.startsWith('-') && a !== '-' && !/^-\d+$|^-\d*\.\d+$/.test(a)

function findLong(spec: Spec, name: string): Opt {
  const found = spec.options.find(o => o.flags.includes(name))
  if (!found) throw fail(spec, `unrecognized arguments: ${name}`)
  return found
}

export function parse(spec: Spec, argv: readonly string[]): Parsed {
  const out: Parsed = {}
  for (const o of spec.options) out[o.dest] = o.kind === OptKind.Flag ? false : o.kind === OptKind.Append ? (o.dflt === undefined ? null : o.dflt) : (o.dflt ?? null)
  for (const p of spec.positionals) out[p.dest] = null
  const seen = new Set<Opt>()
  const words: string[] = []
  const unknown: string[] = []
  let rest = false

  const take = (o: Opt, value: string | undefined, next: () => string | undefined) => {
    seen.add(o)
    if (o.kind === OptKind.Flag) {
      if (value !== undefined) throw fail(spec, `argument ${shown(o)}: takes no value, not ${JSON.stringify(value)}`)
      out[o.dest] = true
      return
    }
    const v = value ?? next()
    if (v === undefined) throw fail(spec, `argument ${shown(o)}: expected one argument`)
    let typed: unknown = v
    if (o.int) {
      const n = integer(v)
      if (n === null) throw fail(spec, `argument ${shown(o)}: needs a whole number, not ${JSON.stringify(v)}`)
      typed = n
    }
    if (o.choices && !o.choices.includes(v)) throw fail(spec, `argument ${shown(o)}: invalid choice: ${JSON.stringify(v)} (choose from ${o.choices.join(', ')})`)
    if (o.kind === OptKind.Append) out[o.dest] = [...((out[o.dest] as unknown[] | null) ?? []), typed]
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
