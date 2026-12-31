type Listed = { readonly id: string; readonly isRunning: boolean; readonly result?: { readonly at: number } | null }

export function sends(clock: () => number = Date.now) {
  const sent = new Map<string, { at: number; isDone: boolean }>()
  return {
    begin: (id: string): boolean => {
      if (sent.has(id)) return false
      sent.set(id, { at: clock(), isDone: false })
      return true
    },
    end: (id: string, isDone: boolean): void => {
      const mine = sent.get(id)
      if (isDone && mine) mine.isDone = true
      else sent.delete(id)
    },
    mark<S extends { proposals: Listed[] }>(snap: S): S {
      if (!sent.size) return snap
      const listed = new Map(snap.proposals.map(p => [p.id, p]))
      for (const [id, { at, isDone }] of sent) {
        const p = listed.get(id)
        if (isDone && (!p || (p.result?.at ?? 0) > at)) sent.delete(id)
      }
      return { ...snap, proposals: snap.proposals.map(p => (sent.has(p.id) && !p.isRunning ? { ...p, isRunning: true } : p)) }
    },
  }
}

export function nextFree<P extends Listed>(list: readonly P[], id: string, isFree: (p: P) => boolean = p => !p.isRunning): P | undefined {
  const i = list.findIndex(p => p.id === id)
  const isNext = (p: P) => p.id !== id && isFree(p)
  return list.slice(i + 1).find(isNext) ?? list.slice(0, Math.max(i, 0)).findLast(isNext)
}
