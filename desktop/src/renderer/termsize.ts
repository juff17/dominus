import { TERMINAL_TEXT } from '../../../backend/settings/terminal-size.ts'

export const Zoom = { In: 'in', Out: 'out', Reset: 'reset' } as const
export type Zoom = (typeof Zoom)[keyof typeof Zoom]

const ZOOM_KEYS: Record<string, Zoom> = { '+': Zoom.In, '=': Zoom.In, '-': Zoom.Out, '0': Zoom.Reset }
type KeyLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'metaKey'>
export const zoomOf = (e: KeyLike): Zoom | null => (e.ctrlKey && !e.altKey && !e.metaKey ? (ZOOM_KEYS[e.key] ?? null) : null)

const SAVE_MS = 300

type Save = (size: number) => Promise<string>

export function termSize(save: Save, failed: (why: string) => void) {
  let size: number = TERMINAL_TEXT.start
  let saved = size
  let picks = 0
  let isUnsaved = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const listeners = new Set<(size: number) => void>()
  const show = (next: number) => {
    if (next === size) return
    size = next
    for (const l of listeners) l(size)
  }
  const store = async () => {
    const pick = picks
    const sent = size
    const why = await save(sent).catch((err: unknown) => (err instanceof Error ? err.message : String(err)))
    if (!why) saved = sent
    if (pick !== picks) return
    isUnsaved = false
    if (!why) return
    show(saved)
    failed(why)
  }
  return {
    now: () => size,
    heard(value: unknown) {
      if (typeof value !== 'number') return
      saved = value
      if (!isUnsaved) show(value)
    },
    zoom(z: Zoom) {
      const next = z === Zoom.Reset ? TERMINAL_TEXT.start : Math.min(TERMINAL_TEXT.max, Math.max(TERMINAL_TEXT.min, size + (z === Zoom.In ? 1 : -1)))
      if (next === size) return
      picks++
      isUnsaved = true
      show(next)
      clearTimeout(timer)
      timer = setTimeout(() => void store(), SAVE_MS)
    },
    follow(l: (size: number) => void): () => void {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
  }
}
