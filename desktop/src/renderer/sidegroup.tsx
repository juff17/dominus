import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import { countOf, folded } from './fold.ts'
import { Badge, Pill } from './parts.tsx'
import type { Look } from './states.ts'
import { Chevron } from './icons.tsx'
import { Empty } from './ui.tsx'

const keyOf = (id: string) => `dominus.sessions.group.${id}`

type Props<T extends { id: string }> = {
  id: string
  name: string
  look?: Look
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

export function SideGroup<T extends { id: string }>({ id, name, look, rows, count = rows.length, total = rows.length, older, foot, selected, isSearching, isShutAtFirst = false, isShutOnRestart = false, isTail = false, first, more = 'more', empty, children }: Props<T>) {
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
      <button type="button" class="link side-group-head" aria-expanded={isOpen} onClick={toggle}>
        {!look && <Chevron isShut={!isOpen} size={12} />}
        {look ? <Badge look={look} isSmall /> : <span>{name}</span>}
        {look && (
          <span class="side-group-fold">
            <Chevron isShut={!isOpen} size={12} />
          </span>
        )}
        <span class="grow" />
        <Pill>{count}</Pill>
      </button>
      {isOpen && shown.map(children)}
      {isOpen && !rows.length && empty && <Empty isSmall>{empty}</Empty>}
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
