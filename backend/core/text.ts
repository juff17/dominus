import { logger } from './log.ts'
import textFile from './text.json' with { type: 'json' }

export type Plural = { one?: string; other: string }
export type TextNode = string | boolean | readonly TextNode[] | Plural | TextTree
export type TextTree = { [key: string]: TextNode }
export type Vars = Record<string, string | number>

export const TEXT: TextTree = textFile as TextTree

const log = logger('text')
const missing = new Set<string>()

export function lookup(path: string, from: TextNode = TEXT): TextNode | undefined {
  let at: TextNode = from
  for (const part of path.split('.')) {
    if (typeof at !== 'object' || Array.isArray(at) || !Object.hasOwn(at, part)) return undefined
    at = (at as TextTree)[part]
  }
  return at
}

const isTree = (v: TextNode | undefined): v is TextTree => typeof v === 'object' && v !== null && !Array.isArray(v)

export function text<T extends object = TextTree>(path: string): Partial<T> {
  const v = lookup(path)
  if (isTree(v)) return v as Partial<T>
  warnMissing(path)
  return {}
}

function warnMissing(id: string): void {
  if (missing.has(id)) return
  missing.add(id)
  log.warn('text missing', { id })
}

export const fill = (s: string, vars: Vars = {}): string =>
  s.replace(/\{(\w+)\}/g, (all, name: string) => (Object.hasOwn(vars, name) ? String(vars[name]) : all))

const isPlural = (v: TextNode | undefined): v is Plural => isTree(v) && typeof v.other === 'string'

export function t(path: string, vars?: Vars): string {
  let v = lookup(path)
  if (isPlural(v)) v = vars?.n === 1 && v.one !== undefined ? v.one : v.other
  if (typeof v !== 'string') {
    warnMissing(path)
    return path
  }
  return vars ? fill(v, vars) : v
}

if (import.meta.main) {
  const [path, ...pairs] = process.argv.slice(2)
  const vars = Object.fromEntries(pairs.map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]))
  process.stdout.write(`${t(path, vars)}\n`)
}
