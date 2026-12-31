type Listed = { readonly id: string; readonly isRunning: boolean }

export function sends() {
  const sent = new Map<string, { isDone: boolean }>()
  return {
    begin: (id: string): boolean => {
      if (sent.has(id)) return false
      sent.set(id, { isDone: false })
      return true
    },
    end: (id: string, isDone: boolean): void => {
      if (isDone) sent.set(id, { isDone })
      else sent.delete(id)
    },
    mark<S extends { proposals: Listed[] }>(snap: S): S {
      if (!sent.size) return snap
      const listed = new Set(snap.proposals.map(p => p.id))
      for (const [id, { isDone }] of sent) if (isDone && !listed.has(id)) sent.delete(id)
      return { ...snap, proposals: snap.proposals.map(p => (sent.has(p.id) && !p.isRunning ? { ...p, isRunning: true } : p)) }
    },
  }
}

export function nextFree<P extends Listed>(list: readonly P[], id: string, isFree: (p: P) => boolean = p => !p.isRunning): P | undefined {
  const i = list.findIndex(p => p.id === id)
  const isNext = (p: P) => p.id !== id && isFree(p)
  return list.slice(i + 1).find(isNext) ?? list.slice(0, Math.max(i, 0)).findLast(isNext)
}
