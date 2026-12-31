import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { REPO } from '../harness.mjs'

export const SPEC_FILE = join(REPO, 'docs/api/openapi.yaml')
export const spec = parse(readFileSync(SPEC_FILE, 'utf8'))

const METHODS = ['get', 'post', 'put', 'patch', 'delete']

export const operations = Object.entries(spec.paths).flatMap(([path, item]) =>
  METHODS.filter(m => item[m]).map(m => ({
    method: m.toUpperCase(),
    path,
    re: new RegExp(`^${path.replace(/\{\w+\}/g, '[^/]+')}$`),
    op: item[m],
  })),
)

export function operationOf(method, url) {
  const path = url.split('?')[0]
  const hits = operations.filter(o => o.method === method && o.re.test(path))
  return hits.find(o => !o.path.includes('{')) ?? hits[0] ?? null
}

export function resolve(s) {
  let x = s
  while (x?.$ref) x = x.$ref.split('/').slice(1).reduce((o, k) => o[k], spec)
  return x
}

const typeOf = v => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v)
const fits = (want, v) => {
  const got = typeOf(v)
  return want === got || (want === 'number' && got === 'integer')
}

export function validate(schema, value, at = '$', nullIsLeftOut = false) {
  const s = resolve(schema)
  if (!s) return []
  const errs = []
  if (s.allOf) for (const sub of s.allOf) errs.push(...validate(sub, value, at, nullIsLeftOut))
  if (s.oneOf || s.anyOf) {
    const alts = s.oneOf ?? s.anyOf
    if (!alts.some(sub => validate(sub, value, at, nullIsLeftOut).length === 0)) errs.push(`${at}: fits none of its alternatives`)
  }
  if (s.type) {
    const types = Array.isArray(s.type) ? s.type : [s.type]
    if (!types.some(t => fits(t, value))) return [...errs, `${at}: ${typeOf(value)} is not ${types.join('|')}`]
  }
  if (s.enum && !s.enum.includes(value)) errs.push(`${at}: ${JSON.stringify(value)} not in ${JSON.stringify(s.enum)}`)
  if (s.const !== undefined && s.const !== value) errs.push(`${at}: is not ${JSON.stringify(s.const)}`)
  if (typeof value === 'string') {
    if (s.minLength && value.length < s.minLength) errs.push(`${at}: shorter than ${s.minLength}`)
    if (s.maxLength !== undefined && value.length > s.maxLength) errs.push(`${at}: longer than ${s.maxLength}`)
    if (s.pattern && !new RegExp(s.pattern, 'u').test(value)) errs.push(`${at}: does not match ${s.pattern}`)
  }
  if (typeof value === 'number') {
    if (s.minimum !== undefined && value < s.minimum) errs.push(`${at}: less than ${s.minimum}`)
    if (s.maximum !== undefined && value > s.maximum) errs.push(`${at}: more than ${s.maximum}`)
  }
  if (Array.isArray(value)) {
    if (s.minItems && value.length < s.minItems) errs.push(`${at}: fewer than ${s.minItems} items`)
    if (s.maxItems !== undefined && value.length > s.maxItems) errs.push(`${at}: more than ${s.maxItems} items`)
    if (s.items) value.forEach((v, i) => errs.push(...validate(s.items, v, `${at}[${i}]`, nullIsLeftOut)))
  } else if (value && typeof value === 'object') {
    for (const k of s.required ?? []) if (!Object.hasOwn(value, k)) errs.push(`${at}: missing ${k}`)
    if (s.minProperties && Object.keys(value).length < s.minProperties) errs.push(`${at}: fewer than ${s.minProperties} properties`)
    for (const [k, v] of Object.entries(value)) {
      if (nullIsLeftOut && v === null && !s.required?.includes(k)) continue
      if (s.properties && Object.hasOwn(s.properties, k)) errs.push(...validate(s.properties[k], v, `${at}.${k}`, nullIsLeftOut))
      else if (s.additionalProperties === false) errs.push(`${at}: ${k} is not in the schema`)
      else if (typeof s.additionalProperties === 'object') errs.push(...validate(s.additionalProperties, v, `${at}.${k}`, nullIsLeftOut))
    }
  }
  return errs
}

const variants = schema => {
  const s = resolve(schema)
  return s ? [s, ...[...(s.allOf ?? []), ...(s.oneOf ?? []), ...(s.anyOf ?? [])].flatMap(variants)] : []
}

export function unlisted(schema, value, at = '$') {
  if (!value || typeof value !== 'object') return []
  const all = Array.isArray(schema) ? schema.flatMap(variants) : variants(schema)
  if (Array.isArray(value)) return value.flatMap((v, i) => unlisted(all.flatMap(s => s.items ?? []), v, `${at}[${i}]`))
  const isOpen = !all.some(s => s.properties) || all.some(s => s.additionalProperties)
  return Object.entries(value).flatMap(([k, v]) => {
    const under = all.flatMap(s => (s.properties && Object.hasOwn(s.properties, k) ? [s.properties[k]] : typeof s.additionalProperties === 'object' ? [s.additionalProperties] : []))
    if (under.length) return unlisted(under, v, `${at}.${k}`)
    return isOpen ? [] : [`${at}: ${k} is served but not in docs/api/openapi.yaml: add it to its api.ts and run npm run spec`]
  })
}

export const nameOf = o => `${o.method} ${o.path}`

export function check(method, url, res) {
  const o = operationOf(method, url)
  if (!o) return [`${method} ${url}: no operation in the spec`]
  if (process.env.DOMINUS_API_SEEN) appendFileSync(process.env.DOMINUS_API_SEEN, `${JSON.stringify({ op: nameOf(o), status: res.status, isOk: res.body?.isOk !== false })}\n`)
  const r = resolve(o.op.responses?.[String(res.status)])
  if (!r) return [`${method} ${o.path}: ${res.status} is not one of its responses (${Object.keys(o.op.responses).join(', ')})`]
  if (!r.content) return res.raw.length ? [`${method} ${o.path} ${res.status}: a body where the spec has none`] : []
  const type = res.type.split(';')[0].trim()
  const media = r.content[type]
  if (!media) return [`${method} ${o.path} ${res.status}: ${type} is not one of ${Object.keys(r.content).join(', ')}`]
  if (!type.includes('json')) return []
  return [...validate(media.schema, res.body), ...unlisted(media.schema, res.body)].map(e => `${method} ${o.path} ${res.status} ${e}`)
}

export const checkOpened = (url, res) => check('GET', url, { status: res.statusCode, type: res.headers['content-type'] ?? '', raw: Buffer.alloc(0) })
