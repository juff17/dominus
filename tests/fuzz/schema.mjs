import { resolve } from '../e2e/openapi.mjs'
import { text } from './junk.mjs'
import { pullUrl } from '../fixtures/names.ts'

const PATTERNS = [
  ['rc|ic|rv|note', ['rc:1', 'note:9']],
  ['^r[0-9]', ['r7', 'r1']],
  ['^c[0-9]', ['c7', 'c7.2']],
  ['0-9a-f', ['0123456789abcdef', 'deadbeef']],
]

/** @param {import('./rng.mjs').Rng} r @param {any} schema @returns {any} */
export function sample(r, schema, depth = 0) {
  const s = resolve(schema)
  if (!s) return null
  if (s.const !== undefined) return s.const
  if (s.enum) return r.pick(s.enum)
  if (s.allOf) return Object.assign({}, ...s.allOf.map(x => sample(r, x, depth)))
  const alternatives = s.oneOf ?? s.anyOf
  if (alternatives) return sample(r, r.pick(alternatives), depth)
  const type = Array.isArray(s.type) ? r.pick(s.type) : s.type
  if (type === 'null') return null
  if (type === 'boolean') return r.chance(0.5)
  if (type === 'integer' || type === 'number') return (s.minimum ?? 0) + r.int(Math.min(1000, (s.maximum ?? 1000) - (s.minimum ?? 0)) + 1)
  if (type === 'array') return Array.from({ length: Math.max(s.minItems ?? 0, depth > 5 ? 0 : r.int(3)) }, () => sample(r, s.items, depth + 1))
  if (type === 'string') return textFor(r, s)
  const out = {}
  for (const [k, v] of Object.entries(s.properties ?? {})) if (s.required?.includes(k) || (depth < 6 && r.chance(0.5))) out[k] = sample(r, v, depth + 1)
  if (typeof s.additionalProperties === 'object' && depth < 6 && r.chance(0.5)) out[r.pick(['a', 'b', '1'])] = sample(r, s.additionalProperties, depth + 1)
  return out
}

function textFor(r, s) {
  if (s.format === 'uri') return r.pick([pullUrl(77), 'https://gitlab.example.com/a/b/-/merge_requests/1'])
  const known = s.pattern ? PATTERNS.find(([part]) => s.pattern.includes(part)) : undefined
  if (known) return r.pick(known[1])
  if (s.pattern) return r.pick(['a1', '1003-retry', '1'])
  return r.chance(0.5) ? r.pick(['words', '1003-retry', '15m', '14:40', 'local/shop/web', '2026-12-16T14:40:00Z']) : text(r).slice(0, s.maxLength) || 'x'
}
