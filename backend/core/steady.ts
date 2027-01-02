export const SET_BACK_MS = 1000

export function steadyClock(wall: () => number = () => Date.now(), awake: () => number = () => performance.now()): () => number {
  let lead = wall() - awake()
  let lost = 0
  return () => {
    const now = wall()
    const gap = now - awake()
    if (gap < lead - SET_BACK_MS) {
      lost += Math.round(lead - gap)
      lead = gap
    } else if (gap > lead) lead = gap
    return now + lost
  }
}

export const isJustNow = (at: number, ms: number, now: number): boolean => Math.abs(now - at) < ms

export const isAhead = (at: number, now: number): boolean => at > now + SET_BACK_MS

export function isAfter(at: number, other: number, now: number): boolean {
  const isOld = isAhead(at, now)
  if (!at || !other) return at > other
  return isOld === isAhead(other, now) ? at > other : !isOld
}
