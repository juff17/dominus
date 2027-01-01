import { useRef, useState } from 'preact/hooks'
import { type Agent, State } from './api.ts'
import { useAdjust, useSync } from './effects.ts'

export const HIDDEN_EVERY_MS = 30_000

export function useChangesBeat({ cmd, state }: Pick<Agent, 'cmd' | 'state'>, isShown: boolean): number {
  const [now, setNow] = useState(0)
  const [read, setRead] = useState(0)
  const latest = useRef(now)
  latest.current = now
  const isHeld = !isShown && state === State.Working
  useAdjust(() => setNow(n => n + 1), [cmd, state])
  useAdjust(() => {
    if (isShown) setNow(n => n + 1)
  }, [isShown])
  useAdjust(() => {
    if (!isHeld) setRead(now)
  }, [now, isHeld])
  useSync(() => {
    if (!isHeld) return null
    const timer = setInterval(() => setRead(latest.current), HIDDEN_EVERY_MS)
    return () => clearInterval(timer)
  }, [isHeld])
  return read
}
