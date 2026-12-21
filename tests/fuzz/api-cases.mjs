import { BOUND_ROUTES, UNWATCHED_ROUTE } from '../../backend/daemon/auth.ts'
import { operationOf, operations, resolve, spec, validate } from '../e2e/openapi.mjs'

export const TOKENS = ['none', 'mcp', 'user']

const LONG = 100_000
const DEEP = 3000
const upper = s => s.replace(/[a-z](?!.*[a-z])/, c => c.toUpperCase())

/** @type {[string, (path: string) => string][]} */
export const SPELLINGS = [
  ['as it is', p => p],
  ['// first', p => `/${p}`],
  ['// after v1', p => p.replace('/v1/', '/v1//')],
  ['// last', p => p.replace(/\/([^/]*)$/, '//$1')],
  ['%2F after v1', p => p.replace('/v1/', '/v1%2F')],
  ['%2F last', p => p.replace(/\/([^/]*)$/, '%2F$1')],
  ['%2f everywhere', p => `/${p.slice(1).replaceAll('/', '%2f')}`],
  ['trailing /', p => `${p}/`],
  ['trailing %2F', p => `${p}%2F`],
  ['upper case', p => p.toUpperCase()],
  ['one letter upper', upper],
  ['one letter escaped', p => p.replace(/[a-z](?!.*[a-z])/, c => `%${c.charCodeAt(0).toString(16)}`)],
  ['/./', p => p.replace('/v1/', '/v1/./')],
  ['/../', p => p.replace('/v1/', '/v1/health/../')],
  ['/%2e%2e/', p => p.replace('/v1/', '/v1/health/%2e%2e/')],
  ['backslash', p => p.replace('/v1/', '/v1\\')],
  ['trailing ;', p => `${p};a=b`],
  ['trailing %00', p => `${p}%00`],
  ['trailing %20', p => `${p}%20`],
  ['whole URL', p => `http://localhost${p}`],
  ['bad escape', p => `${p}%zz`],
]

const strange = ctx => [
  '',
  ' ',
  '0',
  '-1',
  'null',
  'undefined',
  '__proto__',
  'constructor',
  'toString',
  '.',
  '..',
  '../..',
  '../../runtime/agent-hub/api.token',
  '%2e%2e%2f',
  '-rf',
  '--help',
  'a b',
  'é漢字🙂',
  '\u0000',
  'a\u0000b',
  'a\nb',
  '\r\nX-Injected: 1',
  '\ud800',
  '\u202e',
  '*',
  '[',
  '(?:',
  '$(id)',
  '`id`',
  "';--",
  '<script>',
  '{"a":1}',
  ...ctx.places,
]

const NUMBERS = [0, -0, -1, 1, 1.5, 41, 2 ** 31, 2 ** 53, -(2 ** 53), 1e21, 1e308]
const nested = () => {
  let v = /** @type {unknown} */ ('x')
  for (let i = 0; i < DEEP; i++) v = [v]
  return v
}

const anything = (r, ctx) => r.pick([() => null, () => true, () => false, () => r.pick(NUMBERS), () => r.pick(strange(ctx)), () => 'x'.repeat(LONG), () => [], () => ({}), () => [null], () => [[]], () => ({ a: { b: 1 } }), () => ['x', 1], nested])()

function word(r, s, name, ctx) {
  const ids = /id|key|refs?|name|url|target|place|answering|selection/i.test(name) ? ctx.ids : []
  const places = /folder|path|worktree|repo|root/i.test(name) ? ctx.places : []
  const known = [...(s.examples ?? []), ...(s.example === undefined ? [] : [s.example]), ...ids, ...ids, ...places, ...places, 'a', 'Fix the login', 'main', '1', 'a-b-1']
  const fits = known.filter(v => validate(s, v).length === 0)
  if (fits.length) return r.pick(fits)
  return 'a'.repeat(Math.max(1, s.minLength ?? 1))
}

export function valid(r, schema, name, ctx, depth = 0) {
  const s = resolve(schema)
  if (!s) return r.pick(['a', 1, true, null])
  if (s.example !== undefined && typeof s.example === 'object' && r.chance(0.3)) return structuredClone(s.example)
  if (s.const !== undefined) return s.const
  if (s.enum) return r.pick(s.enum)
  if (s.oneOf || s.anyOf) return valid(r, r.pick(s.oneOf ?? s.anyOf), name, ctx, depth)
  if (s.allOf) return Object.assign({}, ...s.allOf.map(sub => valid(r, sub, name, ctx, depth)))
  const type = Array.isArray(s.type) ? r.pick(s.type) : s.type
  if (type === 'null') return null
  if (type === 'boolean') return r.chance(0.5)
  if (type === 'integer' || type === 'number') {
    const low = s.minimum ?? 0
    const high = Math.min(s.maximum ?? 50, low + 50)
    return r.pick([low, high, low + r.int(high - low + 1)])
  }
  if (type === 'array') {
    const least = s.minItems ?? 0
    const n = depth > 4 ? least : Math.max(least, Math.min(r.int(4), s.maxItems ?? 3))
    return Array.from({ length: n }, () => valid(r, s.items, name, ctx, depth + 1))
  }
  if (type === 'object' || s.properties) {
    /** @type {Record<string, unknown>} */
    const o = {}
    for (const [k, sub] of Object.entries(s.properties ?? {})) if (s.required?.includes(k) || (depth < 5 && r.chance(0.4))) o[k] = valid(r, sub, k, ctx, depth + 1)
    if (typeof s.additionalProperties === 'object' && r.chance(0.7)) o.a = valid(r, s.additionalProperties, 'a', ctx, depth + 1)
    return o
  }
  return word(r, s, name, ctx)
}

function nodesOf(v, at = []) {
  if (typeof v !== 'object' || v === null || at.length > 8) return [at]
  return [at, ...Object.entries(v).flatMap(([k, x]) => nodesOf(x, [...at, k]))]
}

export function mutated(r, value, ctx) {
  const path = r.pick(nodesOf(value))
  if (!path.length) {
    if (typeof value === 'object' && value !== null && !Array.isArray(value) && r.chance(0.7)) return { ...value, [r.pick(['extra', '__proto__x', 'constructor', 'id', ''])]: anything(r, ctx) }
    return anything(r, ctx)
  }
  const copy = structuredClone(value)
  const parent = path.slice(0, -1).reduce((o, k) => o[k], copy)
  const key = path.at(-1) ?? ''
  if (r.chance(0.25)) {
    if (Array.isArray(parent)) parent.splice(Number(key), 1)
    else delete parent[key]
  } else parent[key] = anything(r, ctx)
  return copy
}

function pastLimits(schema, value, at = []) {
  const s = resolve(schema)
  if (!s) return []
  const subs = [...(s.allOf ?? []), ...(s.oneOf ?? s.anyOf ?? []).filter(sub => validate(sub, value).length === 0)].flatMap(sub => pastLimits(sub, value, at))
  const own = []
  if (s.maxLength !== undefined) own.push('x'.repeat(s.maxLength + 1))
  if (s.minLength) own.push('')
  if (s.enum || s.pattern) own.push('not-one-of-them!')
  if (s.minimum !== undefined) own.push(s.minimum - 1)
  if (s.maximum !== undefined) own.push(s.maximum + 1)
  if (Array.isArray(value)) {
    if (s.maxItems !== undefined && value.length) own.push(Array.from({ length: s.maxItems + 1 }, () => value[0]))
    if (s.minItems) own.push([])
    if (s.items) subs.push(...value.flatMap((v, i) => pastLimits(s.items, v, [...at, i])))
  } else if (typeof value === 'object' && value !== null) for (const [k, sub] of Object.entries(s.properties ?? {})) if (Object.hasOwn(value, k)) subs.push(...pastLimits(sub, value[k], [...at, k]))
  return [...own.map(v => ({ at, v })), ...subs]
}

export function pastOneLimit(r, schema, value) {
  const found = pastLimits(schema, value)
  if (!found.length) return value
  const { at, v } = r.pick(found)
  if (!at.length) return v
  const copy = structuredClone(value)
  at.slice(0, -1).reduce((o, k) => o[k], copy)[at.at(-1)] = v
  return copy
}

function readsAs(schema, text) {
  const s = resolve(schema)
  const types = [s?.type].flat()
  if ((types.includes('integer') || types.includes('number')) && /^-?\d+(\.\d+)?$/.test(text)) return Number(text)
  if (types.includes('boolean') && /^(true|false)$/.test(text)) return text === 'true'
  return text
}

const isInvalid = (schema, value) => Boolean(schema) && validate(schema, value, '$', true).length > 0
const paramsOf = o => [...(spec.paths[o.path].parameters ?? []), ...(o.op.parameters ?? [])].map(resolve)
const escaped = s => encodeURIComponent(s.toWellFormed())

function pathOf(r, o, ctx) {
  let isBad = false
  const path = o.path.replace(/\{(\w+)\}/g, (_m, name) => {
    const p = paramsOf(o).find(x => x.in === 'path' && x.name === name)
    const near = ctx.idsUnder(o.path.split('/')[2])
    const text = r.chance(0.15) ? r.pick(strange(ctx).filter(Boolean)) : String(r.chance(0.85) && near.length ? r.pick(near) : valid(r, p?.schema, name, ctx))
    isBad ||= isInvalid(p?.schema, readsAs(p?.schema, text))
    return escaped(text)
  })
  return { path, isBad }
}

function queryOf(r, o, ctx, isTame) {
  let isBad = false
  const parts = []
  for (const p of paramsOf(o).filter(x => x.in === 'query')) {
    if (p.required ? !isTame && r.chance(0.1) : r.chance(0.6)) {
      isBad ||= Boolean(p.required)
      continue
    }
    const text = !isTame && r.chance(0.3) ? r.pick([...strange(ctx), 'x'.repeat(5000)]) : String(valid(r, p.schema, p.name, ctx))
    isBad ||= isInvalid(p.schema, readsAs(p.schema, text))
    parts.push(`${p.name}=${escaped(text)}`)
  }
  return { query: parts.length ? `?${parts.join('&')}` : '', isBad }
}

function bodyOf(r, o, ctx, isTame) {
  const want = resolve(o.op.requestBody)
  if (!want) return { body: undefined, type: undefined, isBad: false }
  const types = Object.keys(want.content)
  const type = r.pick(types)
  if (!type.includes('json')) {
    const bytes = Buffer.from(Array.from({ length: r.pick([0, 1, 2, 640, 6400]) }, () => r.int(256)))
    return { body: bytes, type: isTame || r.chance(0.8) ? type : 'text/plain', isBad: false }
  }
  if (!isTame && r.chance(0.08)) return { body: undefined, type: undefined, isBad: Boolean(want.required) }
  if (!isTame && r.chance(0.08)) return { body: Buffer.from(r.pick(['{', '[1,', 'nope', '{"a":}', '\u0000', "{'a':1}"])), type, isBad: true }
  const schema = want.content[type].schema
  let value = valid(r, schema, '', ctx)
  if (!isTame && r.chance(0.3)) value = pastOneLimit(r, schema, value)
  else if (!isTame) for (let n = 1 + r.int(2); n > 0; n--) value = mutated(r, value, ctx)
  return { body: Buffer.from(JSON.stringify(value) ?? 'null'), type, isBad: isInvalid(schema, JSON.parse(JSON.stringify(value) ?? 'null')) }
}

export function requestFor(r, o, token, ctx, { isTame = r.chance(0.35), spelling = 0 } = {}) {
  const p = pathOf(r, o, ctx)
  const q = queryOf(r, o, ctx, isTame)
  const b = bodyOf(r, o, ctx, isTame)
  /** @type {Record<string, string>} */
  const headers = {}
  if (b.body) Object.assign(headers, { 'content-type': b.type, 'content-length': String(b.body.length) })
  if (token === 'mcp') headers['dominus-caller'] = isTame || r.chance(0.9) ? 'CALLER' : r.pick(['0', '-1', '1', 'x', '1e3', '99999999999'])
  let isBad = p.isBad || q.isBad || b.isBad
  if (o.method !== 'GET' && r.chance(0.1)) {
    const key = r.pick([`key-${r.int(1e9)}`, 'x'.repeat(200), 'x'.repeat(201), 'a b'])
    headers['idempotency-key'] = key
    isBad ||= !/^[\x21-\x7e]{1,200}$/.test(key)
  }
  const [name, spell] = SPELLINGS[spelling]
  return { op: o, token, spelling: name, method: o.method, path: `${spell(p.path)}${q.query}`, headers, body: b.body, isBad }
}

export function servedBy(method, path) {
  try {
    return operationOf(method, new URL(path, 'http://dominusd').pathname)
  } catch {
    return null
  }
}

const MCP_SCOPES = ['read', 'act', 'propose']
const nameOf = o => `${o.method} ${o.path}`

export const mayCall = (o, token) => o.op['x-scope'] === 'public' || token === 'user' || (token === 'mcp' && MCP_SCOPES.includes(o.op['x-scope']) && BOUND_ROUTES.has(nameOf(o)))
export const isStranger = c => c.token === 'mcp' && c.headers['dominus-caller'] !== 'CALLER' && c.op.op['x-scope'] !== 'public' && nameOf(c.op) !== UNWATCHED_ROUTE

export { operations }
