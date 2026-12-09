export type Work = {
  track<T>(work: Promise<T>): Promise<T>
  busy(): boolean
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
