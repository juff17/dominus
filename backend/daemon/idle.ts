const IDLE_EXIT_MS = 60_000

type World = {
  hasPlace: () => boolean
  isUsed: () => boolean
  isAwaited: () => boolean
  isStopping: () => boolean
  settled: () => Promise<void>
  replaced: () => void
  stop: () => void
  now?: () => number
}

export function idleCheck({ hasPlace, isUsed, isAwaited, isStopping, settled, replaced, stop, now = Date.now }: World, lastUsed: { at: number }): () => Promise<void> {
  let isSettling = false
  const isIdle = (): boolean => !isStopping() && !isUsed() && now() - lastUsed.at > IDLE_EXIT_MS && !isAwaited()
  return async () => {
    if (!hasPlace()) return replaced()
    if (isUsed()) {
      lastUsed.at = now()
      return
    }
    if (isSettling || !isIdle()) return
    isSettling = true
    try {
      await settled()
    } finally {
      isSettling = false
    }
    if (isIdle()) stop()
  }
}
