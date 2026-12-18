import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'

const OVERSCAN = 400
const NEAR = 24

type Props<T extends { key: string }> = {
  rows: readonly T[]
  estimate: (row: T) => number
  children: (row: T) => ComponentChildren
  label: string
  isFollowing: boolean
  onFollow: (on: boolean) => void
  layoutKey: string
  head?: ComponentChildren
  target?: string | null
  onTarget?: () => void
  foot?: number
}

const HEAD = 34

export function VirtualList<T extends { key: string }>({ rows, estimate, children, label, isFollowing, onFollow, layoutKey, head, target, onTarget, foot = 0 }: Props<T>) {
  const box = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const heights = useRef(new Map<string, number>())
  const shape = useRef({ width: 0, layoutKey })
  const anchor = useRef<{ key: string; delta: number } | null>(null)
  const [view, setView] = useState({ top: 0, height: 800 })
  const [, remeasure] = useState(0)
  const shownTarget = useRef<string | null>(null)

  if (shape.current.layoutKey !== layoutKey) {
    heights.current.clear()
    shape.current = { ...shape.current, layoutKey }
  }
  const lead = head ? HEAD : 0
  const offsets = new Float64Array(rows.length + 1)
  offsets[0] = lead
  rows.forEach((r, i) => {
    offsets[i + 1] = (offsets[i] ?? 0) + (heights.current.get(r.key) ?? estimate(r))
  })
  const total = (offsets[rows.length] ?? lead) + foot
  const at = (y: number): number => {
    let lo = 0
    let hi = rows.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if ((offsets[mid + 1] ?? 0) <= y) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  const top = isFollowing ? Math.max(0, total - view.height) : view.top
  const first = at(top - OVERSCAN)
  const last = Math.min(rows.length, at(top + view.height + OVERSCAN) + 1)

  const hold = () => {
    const el = box.current
    if (!el) return
    const i = at(el.scrollTop)
    const row = rows[i]
    anchor.current = row ? { key: row.key, delta: el.scrollTop - (offsets[i] ?? 0) } : null
  }

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const look = () => {
      if (el.clientWidth !== shape.current.width) {
        shape.current.width = el.clientWidth
        heights.current.clear()
      }
      setView({ top: el.scrollTop, height: el.clientHeight })
      remeasure(n => n + 1)
    }
    look()
    const ro = new ResizeObserver(look)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    let isChanged = false
    for (const child of inner.current?.children ?? []) {
      const key = (child as HTMLElement).dataset.key
      const h = (child as HTMLElement).getBoundingClientRect().height
      if (key && h > 0 && Math.abs((heights.current.get(key) ?? -1) - h) > 0.5) {
        heights.current.set(key, h)
        isChanged = true
      }
    }
    if (heights.current.size > rows.length * 3 + 2000) {
      const keys = new Set(rows.map(r => r.key))
      for (const k of heights.current.keys()) if (!keys.has(k)) heights.current.delete(k)
    }
    if (isChanged) {
      remeasure(n => n + 1)
      return
    }
    if (target && shownTarget.current !== target) {
      const i = rows.findIndex(r => r.key.split('|').includes(target))
      if (i >= 0) {
        shownTarget.current = target
        onTarget?.()
        onFollow(false)
        el.scrollTop = Math.max(0, (offsets[i] ?? 0) - el.clientHeight / 3)
        hold()
        return
      }
    }
    if (isFollowing) {
      const end = el.scrollHeight - el.clientHeight
      if (Math.abs(el.scrollTop - end) > 1) el.scrollTop = end
      return
    }
    const a = anchor.current
    const i = a ? rows.findIndex(r => r.key === a.key) : -1
    if (a && i >= 0) {
      const want = (offsets[i] ?? 0) + a.delta
      if (Math.abs(el.scrollTop - want) > 1) el.scrollTop = want
    }
  })

  useEffect(() => {
    const el = box.current
    if (!el) return
    const textOf = (e: MouseEvent) => {
      const t = e.target as HTMLElement
      return t.closest('button') ? null : t.closest('.log-text')
    }
    const down = (e: MouseEvent) => e.shiftKey && textOf(e) && e.preventDefault()
    const click = (e: MouseEvent) => {
      const text = textOf(e)
      if (!text || (!e.shiftKey && window.getSelection()?.toString())) return
      text.parentElement?.querySelector('.log-add')?.dispatchEvent(new MouseEvent('click', { shiftKey: e.shiftKey }))
    }
    el.addEventListener('mousedown', down)
    el.addEventListener('click', click)
    return () => {
      el.removeEventListener('mousedown', down)
      el.removeEventListener('click', click)
    }
  }, [])

  const onScroll = () => {
    const el = box.current
    if (!el) return
    const isAtEnd = el.scrollHeight - el.clientHeight - el.scrollTop <= NEAR
    if (isAtEnd !== isFollowing) onFollow(isAtEnd)
    hold()
    setView({ top: el.scrollTop, height: el.clientHeight })
  }

  return (
    <div ref={box} class="vlist" role="log" aria-live="off" aria-label={label} onScroll={onScroll}>
      <div style={{ position: 'relative', height: total }}>
        {head && <div style={{ height: HEAD, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{head}</div>}
        <div ref={inner} style={{ position: 'absolute', top: 0, left: 0, right: 0, transform: `translateY(${offsets[first] ?? 0}px)` }}>
          {rows.slice(first, last).map(r => (
            <div key={r.key} data-key={r.key}>
              {children(r)}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
