import { pullUrl } from '../fixtures/names.ts'
const WORDS = ['', ' ', '0', '-1', 'a', 'null', 'true', '__proto__', 'constructor', 'toString', 'hasOwnProperty', '../..', '/etc/passwd', '~', '--help', '-x', '$(id)', '`id`', '%zz', '%00', '\0', '\n', '\r\n', '\t', '\x1b[31m', '\u2028', '\ud800', '😀', 'é', '\uE000', '\uE0000\uE001', '\uE0020\uE003', '\uE00299\uE003', '<', '>', '&#x110000;', '&amp;', '&#0;', '"', "'", '\\', '|', '{', '}', '[', ']', '(', ')', '*', '_', '#', '1e999', '9007199254740993', '2026-13-99T99:99:99Z', '2026-12-26T10:00:00Z', pullUrl(77), 'javascript:alert(1)', 'file:///etc/passwd', 'https://gitlab.example.com/a/b/-/merge_requests/1']
const ODD = [null, true, false, 0, -0, -1, 1.5, 1e308, 9007199254740992, [], {}, [[]], [null], '']
const KEYS = ['__proto__', 'constructor', 'toString', 'length', '', 'id', 'name', 'type', 'text', 'url']
const LONG = 60_000

/** @typedef {import('./rng.mjs').Rng} Rng */

/** @param {Rng} r @param {readonly string[]} [own] */
export function text(r, own = []) {
  const from = own.length ? [own, own, WORDS] : [WORDS]
  const part = () => r.pick(r.pick(from))
  if (r.chance(0.3)) return part()
  if (r.chance(0.01)) {
    const unit = Array.from({ length: 1 + r.int(3) }, part).join('') || 'a'
    return unit.repeat(Math.ceil((r.chance(0.3) ? LONG : 3000) / unit.length))
  }
  return Array.from({ length: r.int(12) }, part).join(r.chance(0.3) ? ' ' : '')
}

/** @param {Rng} r @param {string} was @param {readonly string[]} [own] */
export function bent(r, was, own = []) {
  let out = was
  for (let n = 1 + r.int(4); n > 0; n--) {
    const at = r.int(out.length + 1)
    const end = Math.min(out.length, at + r.int(12))
    const how = r.int(4)
    if (how === 0) out = out.slice(0, at) + out.slice(end)
    else if (how === 1) out = out.slice(0, at) + text(r, own) + out.slice(at)
    else if (how === 2) out = out.slice(0, end) + out.slice(at)
    else out = out.slice(0, at) + text(r, own) + out.slice(end)
  }
  return out
}

/** @param {Rng} r @returns {unknown} */
export function value(r, depth = 0) {
  const pick = r.int(depth > 3 ? 2 : 4)
  if (pick === 0) return r.pick(ODD)
  if (pick === 1) return text(r)
  if (pick === 2) return Array.from({ length: r.int(4) }, () => value(r, depth + 1))
  return withKeys(Array.from({ length: r.int(4) }, () => [r.pick(KEYS), value(r, depth + 1)]))
}

function withKeys(pairs) {
  const out = {}
  for (const [key, v] of pairs) Object.defineProperty(out, key, { value: v, enumerable: true, configurable: true, writable: true })
  return out
}

/** @param {Rng} r @param {unknown} was @returns {any} */
export function mutated(r, was, chance = 0.04) {
  if (r.chance(chance)) return typeof was === 'string' && r.chance(0.6) ? bent(r, was) : value(r)
  if (Array.isArray(was)) {
    const out = was.map(v => mutated(r, v, chance))
    if (out.length && r.chance(chance)) out.push(...out.slice(0, 1 + r.int(3)))
    if (out.length && r.chance(chance)) out.splice(r.int(out.length), 1)
    return out
  }
  if (typeof was !== 'object' || was === null) return was
  const pairs = Object.entries(was)
    .filter(() => !r.chance(chance))
    .map(([k, v]) => [k, mutated(r, v, chance)])
  if (r.chance(chance)) pairs.push([r.pick(KEYS), value(r)])
  return withKeys(pairs)
}

/** @param {Rng} r @param {string} json */
export const brokenJson = (r, json) => (r.chance(0.1) ? bent(r, json) : json)
