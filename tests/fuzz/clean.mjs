/** @param {unknown} v @param {string} [at] @returns {string} */
export function unclean(v, at = '$', depth = 0) {
  if (typeof v === 'number' && !Number.isFinite(v)) return `${at} is ${v}`
  if (['function', 'symbol', 'bigint'].includes(typeof v)) return `${at} is a ${typeof v}`
  if (typeof v !== 'object' || v === null || depth > 40) return ''
  if (Array.isArray(v)) return v.map((x, i) => (x === undefined ? `${at}[${i}] is undefined` : unclean(x, `${at}[${i}]`, depth + 1))).find(Boolean) ?? ''
  const proto = Object.getPrototypeOf(v)
  if (proto !== null && proto !== Object.prototype) return `${at} is no plain object`
  for (const [k, x] of Object.entries(v)) {
    const bad = unclean(x, `${at}.${k}`, depth + 1)
    if (bad) return bad
  }
  return ''
}

export const manyLines = text => /[\r\n\x0b\x0c\x85\u2028\u2029]/.test(text)

/** @param {unknown} v @param {string[]} allowed @param {string} what */
export const notOneOf = (v, allowed, what) => (allowed.includes(/** @type {string} */ (v)) ? '' : `${what} is ${JSON.stringify(v) ?? typeof v}`)

export const quietLog = { component: 'fuzz', enabled: () => false, debug() {}, info() {}, warn() {}, error() {}, child: () => quietLog, span: (_name, _fields, fn) => fn() }
