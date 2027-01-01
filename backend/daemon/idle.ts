import type { Holds } from '../agents/holds.ts'
import type { Data } from '../services/data/public.ts'
import type { Engine } from '../services/approvals/public.ts'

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

type Awaited = { holds: Pick<Holds, 'list'>; engine: Pick<Engine, 'hasUnsaved' | 'hasScheduled'>; data: Pick<Data, 'hasOldWatchers'>; isResuming: () => boolean; isInstalling: () => boolean }

export function isAnythingAwaited({ holds, engine, data, isResuming, isInstalling }: Awaited): boolean {
  const isAskingTrust = holds.list().some(r => r.starts.some(s => !s.isAuto))
  return isAskingTrust || engine.hasUnsaved() || data.hasOldWatchers() || isResuming() || isInstalling() || engine.hasScheduled()
}
