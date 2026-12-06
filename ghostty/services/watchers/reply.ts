// Reading a forge's, kubectl's or docker's JSON answer strictly. A field
// that isn't there, or a value of the wrong kind, is a ShapeError naming
// it: the watcher retries a poll that hit one and, if it goes on, reports
// replies it can't read (shared.ts isShape) rather than acting on a guess.

export class ShapeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ShapeError'
  }
}

export type Dict = Record<string, unknown>
export const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v)

const kind = (v: unknown): string => (v === null || v === undefined ? 'null' : Array.isArray(v) ? 'a list' : typeof v === 'object' ? 'an object' : `a ${typeof v}`)

// o[k], which must be there: o must be an object that has k.
export function need(o: unknown, k: string): unknown {
  if (!isDict(o)) throw new ShapeError(`expected an object with "${k}", got ${kind(o)}`)
  if (!Object.hasOwn(o, k)) throw new ShapeError(`no "${k}" in the answer`)
  return o[k] ?? null
}

// o[k], or `dflt` when it's missing or null: o must be an object.
export function opt(o: unknown, k: string, dflt: unknown = null): unknown {
  if (!isDict(o)) throw new ShapeError(`expected an object with "${k}", got ${kind(o)}`)
  return o[k] ?? dflt
}

// v, which must be a list.
export function items(v: unknown, what = 'the answer'): unknown[] {
  if (!Array.isArray(v)) throw new ShapeError(`expected a list for ${what}, got ${kind(v)}`)
  return v
}

// v, which must be text.
export function textIn(v: unknown, what: string): string {
  if (typeof v !== 'string') throw new ShapeError(`expected text for ${what}, got ${kind(v)}`)
  return v
}

// JSON a program printed; not JSON is a ShapeError.
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (err) {
    throw new ShapeError(`not JSON (${err instanceof Error ? err.message : String(err)})`)
  }
}

// A value from an answer as a line puts it: text as it is, nothing as ''.
export const show = (v: unknown): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))

// Whether a value from an answer says something: not null, '', 0, false, or
// an empty list or object.
export const filled = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : isDict(v) ? Object.keys(v).length > 0 : Boolean(v))

// An API time in ms since the epoch; one it can't read is a ShapeError.
export function apiTime(v: unknown, what = 'a time'): number {
  const ms = Date.parse(textIn(v, what))
  if (Number.isNaN(ms)) throw new ShapeError(`not a time for ${what}: ${JSON.stringify(v)}`)
  return ms
}

// Text cut to n characters, counted as people see them: a cut never splits
// an emoji's surrogate pair.
export const cut = (s: string, n: number): string => (s.length <= n ? s : Array.from(s).slice(0, n).join(''))
export const length = (s: string): number => Array.from(s).length
