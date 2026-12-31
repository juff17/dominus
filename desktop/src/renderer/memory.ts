type Json = Readonly<Record<string, unknown>>
type Known = { body: unknown; size: number; isCurrent: boolean; n: number }
type Limits = { entries: number; size: number; each: number; settleMs: number }
export type Ask = { path: string; n: number; isCurrent: boolean; isDropped: boolean }

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null

function isSame(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!isObject(a) || !isObject(b) || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && isSame(a[k], b[k]))
}

function sizeOf(v: unknown, most: number): number {
  if (typeof v === 'string') return v.length + 2
  if (ArrayBuffer.isView(v)) return v.byteLength
  if (!isObject(v)) return 8
  let size = 2
  for (const [k, x] of Object.entries(v)) {
    size += (Array.isArray(v) ? 1 : k.length + 4) + sizeOf(x, most - size)
    if (size > most) return size
  }
  return size
}

const saysItFailed = (body: unknown): boolean => isObject(body) && Boolean(body.err || body.problem)

export function memory({ entries, size: most, each, settleMs }: Limits, now: () => number = () => performance.now()) {
  const known = new Map<string, Known>()
  const asks = new Set<Ask>()
  let size = 0
  let asked = 0
  let writes = 0
  let settledAt = Number.NEGATIVE_INFINITY

  const drop = (path: string): void => {
    size -= known.get(path)?.size ?? 0
    known.delete(path)
  }
  const isSettled = (): boolean => writes === 0 && now() >= settledAt
  const last = (path: string): unknown => {
    const was = known.get(path)
    if (!was) return null
    known.delete(path)
    known.set(path, was)
    return was.body
  }

  return {
    last,
    current: (path: string): unknown => (isSettled() && known.get(path)?.isCurrent ? last(path) : null),
    isSettled,
    ask: (path: string): Ask => {
      const ask = { path, n: ++asked, isCurrent: true, isDropped: false }
      asks.add(ask)
      return ask
    },
    leave: (ask: Ask): void => void asks.delete(ask),
    failed: (ask: Ask): void => {
      asks.delete(ask)
      drop(ask.path)
    },
    heard: <T>(ask: Ask, body: T): T => {
      asks.delete(ask)
      const was = known.get(ask.path)
      if (ask.isDropped || (was && was.n > ask.n)) return body
      if (was && isSame(was.body, body)) {
        known.set(ask.path, { ...was, isCurrent: ask.isCurrent, n: ask.n })
        return was.body as T
      }
      drop(ask.path)
      const its = saysItFailed(body) ? Number.POSITIVE_INFINITY : sizeOf(body, each)
      if (its > each) return body
      known.set(ask.path, { body, size: its, isCurrent: ask.isCurrent, n: ask.n })
      size += its
      for (const path of known.keys()) {
        if (known.size <= entries && size <= most) break
        drop(path)
      }
      return body
    },
    changed: (isStale: (path: string) => boolean): void => {
      for (const [path, k] of known) if (isStale(path)) k.isCurrent = false
      for (const ask of asks) if (isStale(ask.path)) ask.isCurrent = false
    },
    clear: (): void => {
      known.clear()
      size = 0
      for (const ask of asks) ask.isDropped = true
      asks.clear()
    },
    wrote: async <T>(write: Promise<T>): Promise<T> => {
      writes++
      try {
        return await write
      } finally {
        writes--
        settledAt = now() + settleMs
      }
    },
  }
}
