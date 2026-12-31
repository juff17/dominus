export class ShapeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ShapeError'
  }
}

export type Dict = Record<string, unknown>
export const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v)

const kind = (v: unknown): string => (v === null || v === undefined ? 'null' : Array.isArray(v) ? 'a list' : typeof v === 'object' ? 'an object' : `a ${typeof v}`)

export function need(o: unknown, k: string): unknown {
  if (!isDict(o)) throw new ShapeError(`expected an object with "${k}", got ${kind(o)}`)
  if (!Object.hasOwn(o, k)) throw new ShapeError(`no "${k}" in the answer`)
  return o[k] ?? null
}

export function opt(o: unknown, k: string, dflt: unknown = null): unknown {
  if (!isDict(o)) throw new ShapeError(`expected an object with "${k}", got ${kind(o)}`)
  return o[k] ?? dflt
}

export function items(v: unknown, what = 'the answer'): unknown[] {
  if (!Array.isArray(v)) throw new ShapeError(`expected a list for ${what}, got ${kind(v)}`)
  return v
}

export function textIn(v: unknown, what: string): string {
  if (typeof v !== 'string') throw new ShapeError(`expected text for ${what}, got ${kind(v)}`)
  return v
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (err) {
    throw new ShapeError(`not JSON (${err instanceof Error ? err.message : String(err)})`)
  }
}

export const show = (v: unknown): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))

export const filled = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : isDict(v) ? Object.keys(v).length > 0 : Boolean(v))

export function apiTime(v: unknown, what = 'a time'): number {
  const ms = Date.parse(textIn(v, what))
  if (Number.isNaN(ms)) throw new ShapeError(`not a time for ${what}: ${JSON.stringify(v)}`)
  return ms
}

export const cut = (s: string, n: number): string => (s.length <= n ? s : Array.from(s).slice(0, n).join(''))
export const length = (s: string): number => Array.from(s).length
