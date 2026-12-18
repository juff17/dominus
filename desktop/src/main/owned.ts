export function ownedBy<T>(stop: (item: T) => void) {
  const held = new Map<string, { owner: number; item: T }>()
  const keyOf = (owner: number, id: string) => `${owner}/${id}`
  const end = (key: string): void => {
    const was = held.get(key)
    if (!was) return
    held.delete(key)
    stop(was.item)
  }
  return {
    count: (): number => held.size,
    get: (owner: number, id: string): T | undefined => held.get(keyOf(owner, id))?.item,
    set: (owner: number, id: string, item: T): void => void held.set(keyOf(owner, id), { owner, item }),
    forget: (owner: number, id: string): void => void held.delete(keyOf(owner, id)),
    close: (owner: number, id: string): void => end(keyOf(owner, id)),
    closeOwned: (owner: number): void => {
      for (const [key, x] of [...held]) if (x.owner === owner) end(key)
    },
    closeAll: (): void => {
      for (const key of [...held.keys()]) end(key)
    },
  }
}
