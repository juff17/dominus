// docs/api/openapi.yaml as a checker of dominusd's real responses: which
// operation a request was, and whether its response fits the schema written
// for that status and content type. A small JSON Schema subset, the parts
// the file uses: $ref, type (with 'null'), enum, required, properties,
// additionalProperties, items, minItems, minLength, minProperties, allOf,
// oneOf, anyOf.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { REPO } from '../harness.mjs'

export const SPEC_FILE = join(REPO, 'docs/api/openapi.yaml')
export const spec = parse(readFileSync(SPEC_FILE, 'utf8'))

const METHODS = ['get', 'post', 'put', 'patch', 'delete']

// Every operation: { method, path, re, op }.
export const operations = Object.entries(spec.paths).flatMap(([path, item]) =>
  METHODS.filter(m => item[m]).map(m => ({
    method: m.toUpperCase(),
    path,
    re: new RegExp(`^${path.replace(/\{\w+\}/g, '[^/]+')}$`),
    op: item[m],
  })),
)

// The operation a request was: a literal path wins over a template.
export function operationOf(method, url) {
  const path = url.split('?')[0]
  const hits = operations.filter(o => o.method === method && o.re.test(path))
  return hits.find(o => !o.path.includes('{')) ?? hits[0] ?? null
}

function resolve(s) {
  let x = s
  while (x?.$ref) x = x.$ref.split('/').slice(1).reduce((o, k) => o[k], spec)
  return x
}

const typeOf = v => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v)
const fits = (want, v) => {
  const got = typeOf(v)
  return want === got || (want === 'number' && got === 'integer')
}

export function validate(schema, value, at = '$') {
  const s = resolve(schema)
  if (!s) return []
  const errs = []
  if (s.allOf) for (const sub of s.allOf) errs.push(...validate(sub, value, at))
  if (s.oneOf || s.anyOf) {
    const alts = s.oneOf ?? s.anyOf
    if (!alts.some(sub => validate(sub, value, at).length === 0)) errs.push(`${at}: fits none of its alternatives`)
  }
  if (s.type) {
    const types = Array.isArray(s.type) ? s.type : [s.type]
    if (!types.some(t => fits(t, value))) return [...errs, `${at}: ${typeOf(value)} is not ${types.join('|')}`]
  }
  if (s.enum && !s.enum.includes(value)) errs.push(`${at}: ${JSON.stringify(value)} not in ${JSON.stringify(s.enum)}`)
  if (typeof value === 'string' && s.minLength && value.length < s.minLength) errs.push(`${at}: shorter than ${s.minLength}`)
  if (Array.isArray(value)) {
    if (s.minItems && value.length < s.minItems) errs.push(`${at}: fewer than ${s.minItems} items`)
    if (s.items) value.forEach((v, i) => errs.push(...validate(s.items, v, `${at}[${i}]`)))
  } else if (value && typeof value === 'object') {
    for (const k of s.required ?? []) if (!(k in value)) errs.push(`${at}: missing ${k}`)
    if (s.minProperties && Object.keys(value).length < s.minProperties) errs.push(`${at}: fewer than ${s.minProperties} properties`)
    for (const [k, v] of Object.entries(value)) {
      if (s.properties?.[k]) errs.push(...validate(s.properties[k], v, `${at}.${k}`))
      else if (s.additionalProperties === false) errs.push(`${at}: ${k} is not in the schema`)
      else if (typeof s.additionalProperties === 'object') errs.push(...validate(s.additionalProperties, v, `${at}.${k}`))
    }
  }
  return errs
}

// Whether a response fits the spec: [] when it does, else what doesn't.
export function check(method, url, res) {
  const o = operationOf(method, url)
  if (!o) return [`${method} ${url}: no operation in the spec`]
  const r = resolve(o.op.responses?.[String(res.status)])
  if (!r) return [`${method} ${o.path}: ${res.status} is not one of its responses (${Object.keys(o.op.responses).join(', ')})`]
  if (!r.content) return res.raw.length ? [`${method} ${o.path} ${res.status}: a body where the spec has none`] : []
  const type = res.type.split(';')[0].trim()
  const media = r.content[type]
  if (!media) return [`${method} ${o.path} ${res.status}: ${type} is not one of ${Object.keys(r.content).join(', ')}`]
  if (!type.includes('json')) return []
  return validate(media.schema, res.body).map(e => `${method} ${o.path} ${res.status} ${e}`)
}
