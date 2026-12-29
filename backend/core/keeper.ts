export type Keeper<T> = (key: string, read: () => Promise<T>) => Promise<T>

export function keeper<T>(most: number): Keeper<T> {
  const kept = new Map<string, Promise<T>>()
  return (key, read) => {
    const was = kept.get(key)
    const now: Promise<T> =
      was ??
      read().catch((err: unknown) => {
        if (kept.get(key) === now) kept.delete(key)
        throw err
      })
    kept.delete(key)
    kept.set(key, now)
    for (const old of kept.keys()) {
      if (kept.size <= most) break
      kept.delete(old)
    }
    return now
  }
}
