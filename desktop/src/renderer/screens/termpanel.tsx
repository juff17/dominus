import { useEffect, useRef, useState } from 'preact/hooks'
import { Term } from './terminal.tsx'

type Panel = { isOpen: boolean; run: number }

let panel: Panel = { isOpen: false, run: 0 }
const listeners = new Set<() => void>()
const set = (next: Partial<Panel>) => {
  panel = { ...panel, ...next }
  for (const l of listeners) l()
}

export const toggleTermPanel = (): void => set({ isOpen: !panel.isOpen, run: panel.run || 1 })

const ended = () => set({ isOpen: false, run: 0 })

const KEEP_OPEN = '[data-termpanel-toggle], .scrim, [role=dialog], [role=alertdialog]'

export function useTermPanel(): Panel {
  const [, tick] = useState(0)
  useEffect(() => {
    const l = () => tick(n => n + 1)
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  }, [])
  return panel
}

const SHELL: string[] = []

export function TermPanel() {
  const { isOpen, run } = useTermPanel()
  const me = useRef<HTMLElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || e.code !== 'Backquote') return
      e.preventDefault()
      e.stopPropagation()
      toggleTermPanel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  useEffect(() => {
    if (!isOpen) return
    const onDown = (e: PointerEvent) => {
      const target = e.target
      if (!(target instanceof Element) || me.current?.contains(target) || target.closest(KEEP_OPEN)) return
      set({ isOpen: false })
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [isOpen])
  if (!run) return null
  return (
    <aside ref={me} class={`termpanel${isOpen ? ' open' : ''}`} aria-label="Terminal panel" aria-hidden={!isOpen} data-testid="terminal-panel">
      <Term argv={SHELL} cwd="" isShown={isOpen} onExit={ended} testId="panel-terminal" />
    </aside>
  )
}
