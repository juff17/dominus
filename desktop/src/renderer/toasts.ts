
import type { Result } from './api.ts'

export type Toast = Result & { id: number }

export type Toasts = {
  say: (r: Result) => void
  hold: (isHeld: boolean) => void
  current: () => Toast | null
}

export function toasts(onChange: () => void, ms = 5000, timers = { set: setTimeout, clear: clearTimeout }): Toasts {
  const { set, clear } = timers
  let toast: Toast | null = null
  let isHeld = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let id = 0
  const close = () => {
    timer = undefined
    toast = null
    isHeld = false
    onChange()
  }
  const arm = () => {
    if (timer !== undefined) clear(timer)
    timer = isHeld || !toast ? undefined : set(close, ms)
  }
  return {
    say: r => {
      if (!r.message) return
      toast = { ...r, id: ++id }
      arm()
      onChange()
    },
    hold: held => {
      isHeld = held
      arm()
    },
    current: () => toast,
  }
}
