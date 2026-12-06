// Python's own words for values and failures. Skills and the Monitors view
// read the watchers' event lines in this form, so the watchers print every
// value and every failure the way Python prints it: None, True, 'quoted'
// keys, "KeyError: 'head'", "[Errno 2] No such file or directory: 'gh'".
// The accessors here fail as Python's d[k] and d.get(k) fail, so a forge
// reply of an unexpected shape is told in the same words.

// A failure in Python's terms: `type` is the exception's class name, and
// `message` what str() of it gave.
export class PyError extends Error {
  readonly type: string
  constructor(type: string, message: string) {
    super(message)
    this.name = type
    this.type = type
  }
}

export const keyError = (key: unknown): PyError => new PyError('KeyError', pyRepr(key))
export const typeError = (message: string): PyError => new PyError('TypeError', message)
export const valueError = (message: string): PyError => new PyError('ValueError', message)
export const attributeError = (v: unknown, attr: string): PyError => new PyError('AttributeError', `'${typeName(v)}' object has no attribute '${attr}'`)

export type Dict = Record<string, unknown>
export const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v)

// The class Python would give a value parsed from JSON.
export function typeName(v: unknown): string {
  if (v === null || v === undefined) return 'NoneType'
  if (typeof v === 'boolean') return 'bool'
  if (typeof v === 'number') return Number.isInteger(v) ? 'int' : 'float'
  if (typeof v === 'string') return 'str'
  if (Array.isArray(v)) return 'list'
  if (v instanceof Set) return 'set'
  if (v instanceof Map) return 'dict'
  return 'dict'
}

const ESCAPES: Record<string, string> = { '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' }
const hex = (n: number, width: number): string => n.toString(16).padStart(width, '0')

// repr() of a str: single quotes unless it holds one and no double quote.
function reprStr(s: string): string {
  const quote = s.includes("'") && !s.includes('"') ? '"' : "'"
  let out = quote
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0
    if (ch === quote) out += `\\${ch}`
    else if (ESCAPES[ch]) out += ESCAPES[ch]
    else if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0xa0) || code === 0xad) out += `\\x${hex(code, 2)}`
    else if (code === 0x2028 || code === 0x2029 || (code >= 0xd800 && code <= 0xdfff)) out += `\\u${hex(code, 4)}`
    else out += ch
  }
  return out + quote
}

// repr() of a float, as Python writes it: shortest round trip, an
// exponent of at least two digits, and a ".0" on a whole number.
function reprFloat(n: number): string {
  if (Number.isNaN(n)) return 'nan'
  if (!Number.isFinite(n)) return n > 0 ? 'inf' : '-inf'
  const s = String(n)
  const e = /^(-?[\d.]+)e([+-])(\d+)$/.exec(s)
  if (e) return `${e[1]}e${e[2]}${e[3].padStart(2, '0')}`
  return s
}

export function pyRepr(v: unknown): string {
  if (v === null || v === undefined) return 'None'
  if (typeof v === 'boolean') return v ? 'True' : 'False'
  if (typeof v === 'number') return Number.isInteger(v) && Math.abs(v) < 1e16 ? String(v) : reprFloat(v)
  if (typeof v === 'string') return reprStr(v)
  if (Array.isArray(v)) return `[${v.map(pyRepr).join(', ')}]`
  if (v instanceof Set) return v.size ? `{${[...v].map(pyRepr).join(', ')}}` : 'set()'
  if (isDict(v)) return `{${Object.entries(v).map(([k, x]) => `${reprStr(k)}: ${pyRepr(x)}`).join(', ')}}`
  return String(v)
}

// str() of a value, as an f-string puts it in a line.
export const pyStr = (v: unknown): string => (typeof v === 'string' ? v : pyRepr(v))

// Python's truth: None, False, 0, '' and empty lists and dicts are false.
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false
  if (typeof v === 'number') return !Number.isNaN(v)
  if (Array.isArray(v)) return v.length > 0
  if (v instanceof Set || v instanceof Map) return v.size > 0
  if (isDict(v)) return Object.keys(v).length > 0
  return true
}

// a or b.
export const or = <A, B>(a: A, b: B): A | B => (truthy(a) ? a : b)

// == as Python compares JSON values: True == 1, and 1 == 1.0.
export function pyEq(a: unknown, b: unknown): boolean {
  const numeric = (x: unknown) => typeof x === 'number' || typeof x === 'boolean'
  if (numeric(a) && numeric(b)) return Number(a) === Number(b)
  if (a === undefined) a = null
  if (b === undefined) b = null
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => pyEq(x, b[i]))
  return a === b
}

// d[k]: a missing key is a KeyError, as is a list index out of range an
// IndexError, and anything else that can't be indexed a TypeError.
export function item(o: unknown, k: string | number): unknown {
  if (Array.isArray(o)) {
    if (typeof k !== 'number') throw typeError('list indices must be integers or slices, not str')
    const i = k < 0 ? o.length + k : k
    if (i < 0 || i >= o.length) throw new PyError('IndexError', 'list index out of range')
    return o[i]
  }
  if (isDict(o)) {
    if (typeof k === 'string' && Object.hasOwn(o, k)) return o[k] ?? null
    throw keyError(k)
  }
  if (typeof o === 'string') throw typeError(typeof k === 'number' ? 'string index out of range' : "string indices must be integers, not 'str'")
  throw typeError(`'${typeName(o)}' object is not subscriptable`)
}

// d.get(k, default): only a dict has one.
export function get(o: unknown, k: string, dflt: unknown = null): unknown {
  if (!isDict(o)) throw attributeError(o, 'get')
  return Object.hasOwn(o, k) ? (o[k] ?? null) : dflt
}

// A string's method called on a value that may not be one.
export function asStr(v: unknown, method: string): string {
  if (typeof v !== 'string') throw attributeError(v, method)
  return v
}

// `for x in v`: a list's items, a dict's keys, a str's characters.
export function iter(v: unknown): unknown[] {
  if (Array.isArray(v)) return v
  if (typeof v === 'string') return [...v]
  if (v instanceof Set) return [...v]
  if (isDict(v)) return Object.keys(v)
  throw typeError(`'${typeName(v)}' object is not iterable`)
}

export function len(v: unknown): number {
  if (Array.isArray(v)) return v.length
  if (typeof v === 'string') return [...v].length
  if (v instanceof Set || v instanceof Map) return v.size
  if (isDict(v)) return Object.keys(v).length
  throw typeError(`object of type '${typeName(v)}' has no len()`)
}

// s[:n] of a str, counted in characters as Python counts them.
export function head(v: unknown, n: number): string {
  if (typeof v !== 'string') throw typeError(`'${typeName(v)}' object is not subscriptable`)
  return cpSlice(v, n)
}

export const cpLen = (s: string): number => Array.from(s).length
export function cpSlice(s: string, end: number, start = 0): string {
  // Code units never number fewer than characters: a short one needs no count.
  if (start === 0 && s.length <= end) return s
  return Array.from(s).slice(start, end).join('')
}

// ', '.join(parts): each must be a str.
export function join(sep: string, parts: unknown[]): string {
  parts.forEach((p, i) => {
    if (typeof p !== 'string') throw typeError(`sequence item ${i}: expected str instance, ${typeName(p)} found`)
  })
  return parts.join(sep)
}

// What str.split(), str.strip() and str.isspace() take for whitespace.
const WS = '\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000'
const WS_RUN = new RegExp(`[${WS}]+`, 'u')
const LEAD = new RegExp(`^[${WS}]+`, 'u')
const TRAIL = new RegExp(`[${WS}]+$`, 'u')
export const WHITESPACE = new RegExp(`[${WS}]`, 'u')
export const pySplit = (s: string): string[] => s.split(WS_RUN).filter(Boolean)
export const pyStrip = (s: string): string => s.replace(LEAD, '').replace(TRAIL, '')
export const pyRstrip = (s: string): string => s.replace(TRAIL, '')

// str.splitlines(): every line boundary Python knows.
export const splitlines = (s: string): string[] => {
  const lines = s.split(/\r\n|[\n\r\x0b\x0c\x1c-\x1e\x85\u2028\u2029]/u)
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines
}

// urllib.parse.quote: UTF-8 bytes, letters, digits and _.-~ kept, and `safe`.
export function quote(v: unknown, safe = '/'): string {
  if (typeof v !== 'string') throw typeError(`quote() doesn't support '${typeName(v)}' objects`)
  let out = ''
  for (const byte of new TextEncoder().encode(v)) {
    const ch = String.fromCharCode(byte)
    out += /[A-Za-z0-9_.\-~]/.test(ch) || (byte < 0x80 && safe.includes(ch)) ? ch : `%${hex(byte, 2).toUpperCase()}`
  }
  return out
}

// json.dumps: ", " and ": " between items, everything past ASCII escaped,
// and with `indent` the layout of json.dumps(indent=n). The state and notes
// files are written in this one layout.
export function pyJson(v: unknown, indent?: number, depth = 0): string {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return 'NaN'
    if (!Number.isFinite(v)) return v > 0 ? 'Infinity' : '-Infinity'
    return pyRepr(v)
  }
  if (typeof v === 'string') return JSON.stringify(v).replace(/[\u007f-￿]/g, c => (c === '\u007f' ? c : `\\u${hex(c.charCodeAt(0), 4)}`))
  const pad = indent === undefined ? '' : `\n${' '.repeat(indent * (depth + 1))}`
  const end = indent === undefined ? '' : `\n${' '.repeat(indent * depth)}`
  const sep = indent === undefined ? ', ' : ','
  if (Array.isArray(v) || v instanceof Set) {
    const items = [...v]
    return items.length ? `[${pad}${items.map(x => pyJson(x, indent, depth + 1)).join(sep + pad)}${end}]` : '[]'
  }
  const entries = Object.entries(v as Dict).filter(([, x]) => x !== undefined)
  return entries.length ? `{${pad}${entries.map(([k, x]) => `${pyJson(k)}: ${pyJson(x, indent, depth + 1)}`).join(sep + pad)}${end}}` : '{}'
}

// json.loads, failing as a ValueError named JSONDecodeError with the
// position Python reports, where V8 says it.
export function pyLoads(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (err) {
    // Where the value should start, past any leading whitespace. V8's own
    // position once it got into one.
    const start = text.length - text.replace(/^[ \t\n\r]+/, '').length
    const at = /position (\d+)/.exec(err instanceof Error ? err.message : '')
    const pos = at && /^["{[\-0-9tfn]/.test(text.slice(start)) ? Number(at[1]) : start
    const before = text.slice(0, pos)
    const line = before.split('\n').length
    const col = pos - before.lastIndexOf('\n')
    throw new PyError('JSONDecodeError', `Expecting value: line ${line} column ${col} (char ${pos})`)
  }
}

// ------------------------------------------------------------ time

// A time as Python's datetime holds it: microseconds since the epoch, and
// whether it named its zone (an aware datetime).
export type When = { us: number; aware: boolean }

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2})(?::?(\d{2})(?::?(\d{2})(?:[.,](\d+))?)?)?)?(Z|[+-]\d{2}(?::?\d{2}(?::?\d{2}(?:\.\d+)?)?)?)?$/

// datetime.fromisoformat of an API's time, its Z made +00:00. A time
// without a zone is read as local time, as Python's astimezone() reads a
// naive one.
export function fromIso(v: unknown): When {
  const s = asStr(v, 'replace').replace(/Z/g, '+00:00')
  const m = ISO.exec(s)
  if (!m) throw valueError(`Invalid isoformat string: ${pyRepr(s)}`)
  const [, y, mo, d, h = '0', mi = '0', sec = '0', frac = '', zone] = m
  const micro = Number(frac.slice(0, 6).padEnd(6, '0'))
  const [Y, M, D, H, MI, S] = [Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(sec)]
  if (M < 0 || M > 11 || D < 1 || D > 31 || H > 23 || MI > 59 || S > 59) throw valueError(`Invalid isoformat string: ${pyRepr(s)}`)
  if (!zone) return { us: new Date(Y, M, D, H, MI, S).getTime() * 1000 + micro, aware: false }
  let offset = 0
  const z = /^([+-])(\d{2}):?(\d{2})?/.exec(zone)
  if (z) offset = (z[1] === '-' ? -1 : 1) * (Number(z[2]) * 60 + Number(z[3] ?? 0))
  return { us: (Date.UTC(Y, M, D, H, MI, S) - offset * 60_000) * 1000 + micro, aware: true }
}

// Now, to the microsecond where the clock has it.
export const nowUs = (): number => Math.round((performance.timeOrigin + performance.now()) * 1000)

const two = (n: number): string => String(n).padStart(2, '0')
// strftime("%Y-%m-%dT%H:%M:%SZ") of a time in UTC, and with ".%f" before the Z.
export function utcStamp(us: number, micro = false): string {
  const ms = Math.floor(us / 1000)
  const d = new Date(ms)
  const base = `${String(d.getUTCFullYear()).padStart(4, '0')}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}T${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`
  if (!micro) return `${base}Z`
  const frac = ((us % 1_000_000) + 1_000_000) % 1_000_000
  return `${base}.${String(frac).padStart(6, '0')}Z`
}

// ------------------------------------------------------------ failures

const STRERROR: Record<string, [number, string]> = {
  ENOENT: [2, 'No such file or directory'],
  EACCES: [13, 'Permission denied'],
  EPERM: [1, 'Operation not permitted'],
  EEXIST: [17, 'File exists'],
  ENOSPC: [28, 'No space left on device'],
  EROFS: [30, 'Read-only file system'],
  EISDIR: [21, 'Is a directory'],
  ENOTDIR: [20, 'Not a directory'],
  ENOTEMPTY: [39, 'Directory not empty'],
  EIO: [5, 'Input/output error'],
  ELOOP: [40, 'Too many levels of symbolic links'],
  EMFILE: [24, 'Too many open files'],
  ENXIO: [6, 'No such device or address'],
  EAGAIN: [11, 'Resource temporarily unavailable'],
}
const OS_CLASS: Record<string, string> = {
  ENOENT: 'FileNotFoundError',
  EACCES: 'PermissionError',
  EPERM: 'PermissionError',
  EEXIST: 'FileExistsError',
  EISDIR: 'IsADirectoryError',
  ENOTDIR: 'NotADirectoryError',
}

type Errno = Error & { code?: unknown; path?: unknown; errno?: unknown }
const errnoOf = (e: unknown): Errno | null => (e instanceof Error && typeof (e as Errno).code === 'string' && /^E[A-Z0-9]+$/.test(String((e as Errno).code)) ? (e as Errno) : null)

// Whether a failure is one Python raised as OSError: a file or a process
// call the system refused.
const OS_TYPES: ReadonlySet<string> = new Set(['OSError', ...Object.values(OS_CLASS)])
export const isOsError = (e: unknown): boolean => errnoOf(e) !== null || (e instanceof PyError && OS_TYPES.has(e.type))

// An OSError's words for a path or program the system refused.
export function osError(code: string, path?: string): PyError {
  const [n, text] = STRERROR[code] ?? [0, code]
  return new PyError(OS_CLASS[code] ?? 'OSError', path === undefined ? `[Errno ${n}] ${text}` : `[Errno ${n}] ${text}: ${pyRepr(path)}`)
}

// type(e).__name__ and str(e), as Python would say them for this failure.
export function pyName(e: unknown): string {
  if (e instanceof PyError) return e.type
  const errno = errnoOf(e)
  if (errno) return OS_CLASS[String(errno.code)] ?? 'OSError'
  if (e instanceof Error) return e.name
  return 'Exception'
}
export function pyMessage(e: unknown): string {
  if (e instanceof PyError) return e.message
  const errno = errnoOf(e)
  if (errno) {
    const known = STRERROR[String(errno.code)]
    if (known) return typeof errno.path === 'string' ? `[Errno ${known[0]}] ${known[1]}: ${pyRepr(errno.path)}` : `[Errno ${known[0]}] ${known[1]}`
  }
  return e instanceof Error ? e.message : String(e)
}

// The fields a log line gives a failure: err, its message, and errType, its
// class as Python names it.
export const errFields = (e: unknown): { err: string; errType: string } => ({ err: pyMessage(e) || pyName(e), errType: pyName(e) })
