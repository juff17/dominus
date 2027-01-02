
import type { Result } from './api.ts'

type Said = Result & { action?: { name: string; run: () => void }; about?: string }
export type Toast = Said & { id: number }

const ACTION_MS = 8000

export const isShown = (t: Toast, isOff: boolean): boolean => !isOff || (t.isOk && !!t.action)

export type Toasts = {
  say: (r: Said) => void
  hold: (isHeld: boolean) => void
  close: () => void
  forget: (about: string) => void
  current: () => Toast | null
}

export function toasts(onChange: () => void, ms = 5000, timers = { set: setTimeout, clear: clearTimeout }): Toasts {
  const { set, clear } = timers
  let toast: Toast | null = null
  let isHeld = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let id = 0
  let replaced: Toast[] = []
  const close = () => {
    toast = replaced.pop() ?? null
    isHeld = false
    arm()
    onChange()
  }
  const arm = () => {
    if (timer !== undefined) clear(timer)
    timer = isHeld || !toast ? undefined : set(close, toast.action ? ACTION_MS : ms)
  }
  return {
    say: r => {
      if (!r.message) return
      if (toast && !toast.isOk && toast.action) replaced.push(toast)
      toast = { ...r, id: ++id }
      arm()
      onChange()
    },
    hold: held => {
      isHeld = held
      arm()
    },
    close: () => {
      if (toast) close()
    },
    forget: about => {
      replaced = replaced.filter(t => t.about !== about)
      if (toast?.about === about) close()
    },
    current: () => toast,
  }
}
