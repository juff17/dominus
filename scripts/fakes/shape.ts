import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { isRecord } from '../../backend/core/json.ts'

export type Shape = string | [Shape] | { [field: string]: Shape }
export type Read = { read?: string; query?: string; fake?: string; needsLogin?: boolean; shape: Shape }
export type Cli = 'gh' | 'glab'
export type Shapes = Record<Cli, Record<string, Read>> & { parts: Record<string, Shape> }
export type Enums = Record<string, Record<string, string[]>>
export type Real = { compared: string; versions: Record<string, string>; flags: Record<string, string[]>; errors: Record<string, { exit: number; out: string; err: string }>; enums: Enums }

export const ROOT = join(import.meta.dirname, '..', '..')
export const REAL = join(ROOT, 'tests', 'fixtures', 'forge', 'real.json')
export const loadShapes = (): Shapes => JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'forge', 'shapes.json'), 'utf8'))
export const loadReal = (): Real => JSON.parse(readFileSync(REAL, 'utf8'))

export type Against = { parts: Record<string, Shape>; enums: Enums; isFake: boolean; empty?: Set<string> }

const kindOf = (v: unknown): string => (v === undefined ? 'absent' : v === null ? 'null' : Array.isArray(v) ? 'list' : typeof v)

function fits(value: unknown, type: string, enums: Enums): boolean {
  if (type === 'absent' || type === 'null') return kindOf(value) === type
  if (type === 'time') return typeof value === 'string' && (/^@-\d+[mhd]$/.test(value) || !Number.isNaN(Date.parse(value)))
  const named = /^(enum|word):(\w+)\.(\w+)$/.exec(type)
  if (!named) return typeof value === type
  const [, how, forge, name] = named
  const words = enums[forge]?.[name]
  if (!words) throw new Error(`real.json has no ${forge} ${name}: run npm run fakes -- --write`)
  return typeof value === 'string' && (how === 'word' ? words.map(w => w.toLowerCase()) : words).includes(value)
}

export function differences(value: unknown, shape: Shape, a: Against, at = ''): string[] {
  if (typeof shape === 'string') {
    if (shape.startsWith('@')) {
      const part = a.parts[shape.slice(1)]
      if (!part) throw new Error(`shapes.json has no part ${shape}`)
      return differences(value, part, a, at)
    }
    return shape.split('|').some(type => fits(value, type, a.enums)) ? [] : [`${at || 'the answer'} is ${value === undefined ? 'missing' : JSON.stringify(value)}, not ${shape}`]
  }
  if (Array.isArray(shape)) {
    if (!Array.isArray(value)) return [`${at || 'the answer'} is ${kindOf(value)}, not a list`]
    if (!value.length) a.empty?.add(`${at}[]`)
    return value.flatMap(v => differences(v, shape[0], a, `${at}[]`))
  }
  if (!isRecord(value)) return shape.$ === kindOf(value) ? [] : [`${at || 'the answer'} is ${kindOf(value)}, not an object`]
  const fields = Object.keys(shape).filter(k => k !== '$')
  const extra = a.isFake ? Object.keys(value).filter(k => !fields.includes(k)).map(k => `${at}.${k} is not in shapes.json`) : []
  return [...fields.flatMap(k => differences(value[k], shape[k], a, `${at}.${k}`)), ...extra]
}

export function queryFields(query: string): Shape {
  const fragments = new Map<string, string>()
  const body = query.replace(/fragment (\w+) on \w+ (\{[\s\S]*\})\s*$/, (_, name: string, text: string) => {
    fragments.set(name, text)
    return ''
  })
  const words = (text: string): string[] => text.replace(/\([^)]*\)/g, '').match(/\.\.\.|[\w$]+:?|[{}]/g) ?? []
  function read(tokens: string[]): Record<string, Shape> {
    const out: Record<string, Shape> = {}
    let last = ''
    while (tokens.length) {
      const t = tokens.shift() as string
      if (t === '}') return out
      if (t === '{') out[last] = { ...read(tokens) }
      else if (t === '...') {
        const next = tokens.shift() as string
        if (next === 'on') {
          tokens.splice(0, 2)
          Object.assign(out, read(tokens))
        } else Object.assign(out, read(words(fragments.get(next) ?? '').slice(1)))
      } else if (t.endsWith(':')) {
        tokens.shift()
        last = t.slice(0, -1)
        out[last] = ''
      } else {
        last = t
        out[last] = ''
      }
    }
    return out
  }
  return read(words(body.slice(body.indexOf('{') + 1)))
}

export function fieldPaths(shape: Shape, parts: Record<string, Shape>, at = ''): string[] {
  if (typeof shape === 'string') return shape.startsWith('@') ? fieldPaths(parts[shape.slice(1)], parts, at) : [at]
  if (Array.isArray(shape)) return fieldPaths(shape[0], parts, at)
  return Object.keys(shape).filter(k => k !== '$').flatMap(k => fieldPaths(shape[k], parts, `${at}.${k}`))
}
