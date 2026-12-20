import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import { countOf, folded } from './fold.ts'

const keyOf = (id: string) => `dominus.sessions.group.${id}`

type Props<T extends { id: string }> = {
  id: string
  name: string
  color: string
  rows: readonly T[]
  count?: number | string
  total?: number
  older?: ComponentChildren
  foot?: ComponentChildren
  selected?: string
  isSearching: boolean
  isShutAtFirst?: boolean
  isShutOnRestart?: boolean
  isTail?: boolean
  first: number
  more?: string
  empty?: string
  children: (row: T) => ComponentChildren
}

export function SideGroup<T extends { id: string }>({ id, name, color, rows, count = rows.length, total = rows.length, older, foot, selected, isSearching, isShutAtFirst = false, isShutOnRestart = false, isTail = false, first, more = 'more', empty, children }: Props<T>) {
  const kept = isShutOnRestart ? sessionStorage : localStorage
  const [isExpanded, setExpanded] = useState(() => (kept.getItem(keyOf(id)) ?? (isShutAtFirst || isShutOnRestart ? 'shut' : 'open')) === 'open')
  const [isAll, setAll] = useState(false)
  const isOpen = isExpanded || isSearching
  const { shown, hidden } = folded(rows, selected, isSearching || isAll, first)
  const unseen = hidden + Math.max(0, total - rows.length)
  const toggle = () => {
    if (isSearching) return
    kept.setItem(keyOf(id), isExpanded ? 'shut' : 'open')
    setExpanded(!isExpanded)
  }
  return (
    <div class={`side-group ${isTail ? 'tail' : ''}`} data-group={id}>
      <button type="button" class="link side-group-head" aria-expanded={isOpen} onClick={toggle} style={{ color }}>
        <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true" style={{ fill: 'none', stroke: 'currentColor', strokeWidth: 3, strokeLinecap: 'round', transform: isOpen ? undefined : 'rotate(-90deg)' }}>
          <path d="M6 9l6 6 6-6" />
        </svg>
        <span class="grow">{name}</span>
        <span class="mono" style={{ fontWeight: 400 }}>
          {count}
        </span>
      </button>
      {isOpen && shown.map(children)}
      {isOpen && !rows.length && empty && (
        <span class="sub" style={{ padding: '4px 8px', fontSize: 'var(--text-sm)' }}>
          {empty}
        </span>
      )}
      {isOpen && (isAll || isSearching) && older}
      {isOpen && !isSearching && (hidden > 0 || (isAll && rows.length > first)) && (
        <button type="button" class="link more-btn" aria-expanded={isAll} onClick={() => setAll(!isAll)}>
          {isAll ? 'Show fewer' : `Show ${countOf(unseen)} ${more}`}
        </button>
      )}
      {isOpen && foot}
    </div>
  )
}
