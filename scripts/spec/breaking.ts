import { own } from '../../backend/core/own.ts'

type Json = Record<string, unknown>
const Side = { Sent: 'sent', Answered: 'answered' } as const
type Side = (typeof Side)[keyof typeof Side]
type Shape = Json & { type: string }
type Pair = { was: Json; now: Json }

const METHODS = ['get', 'post', 'put', 'patch', 'delete']
const MOST_DEEP = 12
const obj = (v: unknown): Json => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {})
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const names = (v: unknown): string[] => list(v).map(String)

function followed(spec: Json, v: unknown): Json {
  const at = obj(v)
  if (typeof at.$ref !== 'string') return at
  return followed(spec, at.$ref.slice(2).split('/').reduce<unknown>((o, k) => own(obj(o), k), spec))
}

function shapes(spec: Json, v: unknown): Shape[] {
  const at = followed(spec, v)
  const any = [...list(at.anyOf), ...list(at.oneOf)]
  if (any.length) return any.flatMap(x => shapes(spec, x))
  if (Array.isArray(at.allOf)) {
    const all = [at, ...at.allOf.flatMap(x => shapes(spec, x))]
    return [{ type: 'object', properties: Object.assign({}, ...all.map(x => obj(x.properties))), required: all.flatMap(x => list(x.required)) }]
  }
  const fixed = 'const' in at ? [at.const] : list(at.enum)
  const types = [at.type ?? (at.properties ? 'object' : fixed.length ? fixed.map(x => (x === null ? 'null' : typeof x)) : 'any')].flat().map(String)
  return [...new Set(types)].map(type => ({ ...at, type: type === 'integer' ? 'number' : type }))
}

function fixedValues(s: Shape): unknown[] | null {
  if ('const' in s) return [s.const]
  return Array.isArray(s.enum) ? s.enum : null
}

const MOST = ['maxLength', 'maximum', 'maxItems']
const LEAST = ['minLength', 'minimum', 'minItems']

function tighter(was: Shape, now: Shape, at: string): string[] {
  const limit = (s: Shape, name: string, or: number): number => (typeof s[name] === 'number' ? s[name] : or)
  const most = MOST.filter(name => limit(now, name, Number.POSITIVE_INFINITY) < limit(was, name, Number.POSITIVE_INFINITY))
  const least = LEAST.filter(name => limit(now, name, Number.NEGATIVE_INFINITY) > limit(was, name, name === 'minimum' ? Number.NEGATIVE_INFINITY : 0))
  const pattern = now.pattern !== undefined && now.pattern !== was.pattern ? ['pattern'] : []
  return [...most, ...least, ...pattern].map(name => `${at} has a tighter ${name}, ${String(now[name])}`)
}

function differencesOf(specs: Pair, side: Side) {
  const isSent = side === Side.Sent

  function inShape(was: Shape, now: Shape, at: string, depth: number): string[] {
    if ((isSent ? now : was).type === 'any') return []
    if (was.type !== now.type) return [`${at} was ${was.type} and is ${now.type}`]
    const limits = isSent ? tighter(was, now, at) : []
    if (was.type === 'array') return [...limits, ...between(was.items, now.items, `${at}[]`, depth + 1)]
    if (was.type === 'object') return [...inFields(was, now, at, depth), ...inOthers(was, now, at, depth)]
    const [before, after] = [fixedValues(was), fixedValues(now)]
    if (!isSent || !after) return limits
    if (!before) return [...limits, `${at} takes only ${after.join(', ')}`]
    return [...limits, ...before.filter(x => !after.includes(x)).map(x => `${at} no longer takes ${String(x)}`)]
  }

  function inOthers(was: Shape, now: Shape, at: string, depth: number): string[] {
    const [before, after] = [was.additionalProperties, now.additionalProperties]
    if (Object.keys(obj(before)).length === 0) return []
    if (Object.keys(obj(after)).length) return between(before, after, `${at}.*`, depth + 1)
    return after === false || !isSent ? [`${at} no longer has a value for each name`] : []
  }

  function inFields(was: Shape, now: Shape, at: string, depth: number): string[] {
    const [before, after] = [obj(was.properties), obj(now.properties)]
    const [had, has] = [names(was.required), names(now.required)]
    const missing = isSent
      ? [...has.filter(k => !had.includes(k)).map(k => `${at}.${k} must be sent`), ...Object.keys(before).filter(k => !(k in after) && now.additionalProperties === false).map(k => `${at}.${k} is no longer taken`)]
      : had.filter(k => !has.includes(k)).map(k => `${at}.${k} may be missing`)
    return [...missing, ...Object.keys(before).flatMap(k => (k in after ? between(before[k], after[k], `${at}.${k}`, depth + 1) : []))]
  }

  function between(was: unknown, now: unknown, at: string, depth = 0): string[] {
    if (depth > MOST_DEEP) return []
    const [before, after] = [shapes(specs.was, was), shapes(specs.now, now)]
    const [each, among] = isSent ? [before, after] : [after, before]
    return each.flatMap(x => among.map(y => (isSent ? inShape(x, y, at, depth) : inShape(y, x, at, depth))).sort((a, b) => a.length - b.length)[0] ?? [])
  }
  return between
}

const one = (spec: Json, schema: unknown): unknown => followed(spec, schema).items ?? schema

type Compare = (was: unknown, now: unknown, at: string) => string[]

function inContent(specs: Pair, was: unknown, now: unknown, at: string, compare: Compare): string[] {
  const [before, after] = [obj(followed(specs.was, was).content), obj(followed(specs.now, now).content)]
  if (!Object.keys(after).length) return Object.keys(before).length ? [`${at} has no body any more`] : []
  return Object.keys(before).flatMap(type => (type in after ? compare(obj(before[type]).schema, obj(after[type]).schema, at) : [`${at} is no longer ${type}`]))
}

function inOperation(specs: Pair, was: Json, now: Json): string[] {
  const sent = differencesOf(specs, Side.Sent)
  const answered = differencesOf(specs, Side.Answered)
  const given = (spec: Json, op: Json) => list(op.parameters).map(p => followed(spec, p)).filter(p => p.in === 'query' || p.in === 'header')
  const nameOf = (p: Json): string => `${p.in === 'query' ? '?' : 'header '}${String(p.name)}`
  const before = given(specs.was, was)
  const after = given(specs.now, now)
  const [bodyWas, bodyNow] = [followed(specs.was, was.requestBody), followed(specs.now, now.requestBody)]
  const replies = Object.keys(obj(was.responses)).filter(s => s.startsWith('2'))
  const nowReplies = obj(now.responses)
  return [
    ...after.filter(p => p.required === true && !before.some(b => nameOf(b) === nameOf(p) && b.required === true)).map(p => `${nameOf(p)} must be sent`),
    ...before.flatMap(b => after.filter(p => nameOf(p) === nameOf(b)).flatMap(p => sent(one(specs.was, b.schema), one(specs.now, p.schema), nameOf(b)))),
    ...(bodyNow.required === true && bodyWas.required !== true ? ['a body must be sent'] : []),
    ...inContent(specs, bodyWas, bodyNow, 'body', sent),
    ...replies.flatMap(s => (s in nowReplies ? inContent(specs, obj(was.responses)[s], nowReplies[s], s, answered) : [`no longer answers ${s}`])),
  ]
}

export function breaking(was: Json, now: Json): string[] {
  const paths = obj(now.paths)
  return Object.entries(obj(was.paths)).flatMap(([path, ops]) =>
    METHODS.filter(m => m in obj(ops)).flatMap(m => {
      const name = `${m.toUpperCase()} ${path}`
      const next = obj(own(paths, path))[m]
      return next ? inOperation({ was, now }, obj(obj(ops)[m]), obj(next)).map(x => `${name}: ${x}`) : [`${name} is gone`]
    }),
  )
}
