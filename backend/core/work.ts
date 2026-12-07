// Work a view must let finish before it quits: starting agents records them
// only at its end, so quitting halfway would leave one started and
// unrecorded, or not started at all.

export type Work = {
  // Returns the same promise, held until it settles.
  track<T>(work: Promise<T>): Promise<T>
  busy(): boolean
  // Includes work tracked while it waits.
  settled(): Promise<void>
}

export function workSet(): Work {
  const work = new Set<Promise<unknown>>()
  return {
    track(p) {
      work.add(p)
      const done = (): void => void work.delete(p)
      p.then(done, done)
      return p
    },
    busy: () => work.size > 0,
    async settled() {
      while (work.size) await Promise.allSettled([...work])
    },
  }
}
