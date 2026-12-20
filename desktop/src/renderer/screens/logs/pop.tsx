import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'

const EDGE = 8

export const Align = { Left: 'left', Right: 'right' } as const
export type Align = (typeof Align)[keyof typeof Align]
export function Pop({ button, children, width, isOpen, onOpen, label, align = Align.Left }: { button: (o: { isOpen: boolean; toggle: () => void }) => ComponentChildren; children: () => ComponentChildren; width: number; isOpen: boolean; onOpen: (open: boolean) => void; label: string; align?: Align }) {
  const box = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [shift, setShift] = useState(0)
  useEffect(() => {
    if (!isOpen) return
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onOpen(false)
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onOpen(false)
      box.current?.querySelector<HTMLElement>('button, input')?.focus()
    }
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', esc, true)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', esc, true)
    }
  }, [isOpen])
  useLayoutEffect(() => {
    if (!isOpen) return setShift(0)
    const fit = () => {
      const el = panel.current
      if (!el) return
      const r = el.getBoundingClientRect()
      const left = r.left - shift
      const over = left + r.width - (window.innerWidth - EDGE)
      const want = over > 0 ? -over : left < EDGE ? EDGE - left : 0
      if (Math.abs(want - shift) > 1) setShift(want)
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [isOpen, shift])
  return (
    <div ref={box} class="pop-box">
      {button({ isOpen, toggle: () => onOpen(!isOpen) })}
      {isOpen && (
        <div ref={panel} role="dialog" aria-label={label} class="menu log-pop" style={{ [align]: 0, width: `min(${width}px, calc(100vw - 96px))`, transform: shift ? `translateX(${shift}px)` : undefined }}>
          {children()}
        </div>
      )}
    </div>
  )
}
