
import type { Result } from './api.ts'

type Said = Result & { action?: { name: string; run: () => void } }
export type Toast = Said & { id: number }

const ACTION_MS = 8000

export type Toasts = {
  say: (r: Said) => void
  hold: (isHeld: boolean) => void
  close: () => void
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
    timer = isHeld || !toast ? undefined : set(close, toast.action ? ACTION_MS : ms)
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
    close: () => {
      if (timer !== undefined) clear(timer)
      if (toast) close()
    },
    current: () => toast,
  }
}
