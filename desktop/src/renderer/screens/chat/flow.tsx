import type { ComponentChildren } from 'preact'
import { useRef } from 'preact/hooks'
import { useDom } from '../../effects.ts'
import { AHEAD_PX, ShowOlder } from '../../paging.tsx'
import { Banner } from '../../parts.tsx'
import { Tone } from '../../states.ts'
import type { Talking } from './talk.ts'

const NEAR_END = 60
const REST_MS = 1000
const FAR_PX = AHEAD_PX * 2

function isFarUnused(el: HTMLElement, kept: Element): boolean {
  const first = kept.nextElementSibling
  if (!first || el.getBoundingClientRect().top - first.getBoundingClientRect().top < FAR_PX) return false
  const selected = document.getSelection()
  if (selected && !selected.isCollapsed && selected.containsNode(el, true)) return false
  const isAbove = (x: Element | null) => x !== null && el.contains(x) && (kept.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_PRECEDING) !== 0
  return ![document.activeElement, ...el.querySelectorAll('[aria-expanded=true], details[open]')].some(isAbove)
}

type FlowProps = { label: string; isHidden?: boolean; hasOlder: boolean; why: string; paging: Talking['paging']; loaded: number; onOlder: Talking['older']; onFar: (holdPlace: () => boolean) => void; follows: readonly unknown[]; children: ComponentChildren }

export function Flow({ label, isHidden = false, hasOlder, why, paging, loaded, onOlder, onFar, follows, children }: FlowProps) {
  const flow = useRef<HTMLDivElement>(null)
  const isAtEnd = useRef(true)
  const below = useRef<number | null>(null)
  useDom(
    flow,
    el => {
      if (below.current !== null) {
        el.scrollTop = el.scrollHeight - below.current
        below.current = null
      } else if (isAtEnd.current) el.scrollTop = el.scrollHeight
    },
    follows,
  )
  useDom(
    flow,
    el => {
      const sized = new ResizeObserver(() => {
        if (isAtEnd.current) el.scrollTop = el.scrollHeight
      })
      sized.observe(el)
      return () => sized.disconnect()
    },
    [],
  )
  const holdPlace = () => {
    const el = flow.current
    if (!el?.clientHeight) return false
    below.current = el.scrollHeight - el.scrollTop
    return true
  }
  const far = useRef(onFar)
  far.current = onFar
  const resting = useRef<ReturnType<typeof setTimeout>>(undefined)
  useDom(flow, () => () => clearTimeout(resting.current), [])
  const rested = () => {
    resting.current = undefined
    const el = flow.current
    const kept = el?.querySelector('[data-kept-from]')
    if (el?.clientHeight && kept && isAtEnd.current && isFarUnused(el, kept)) far.current(holdPlace)
  }
  return (
    <div
      ref={flow}
      class="chat-flow"
      role="log"
      aria-label={label}
      hidden={isHidden}
      onScroll={e => {
        const el = e.currentTarget
        if (!el.clientHeight) return
        isAtEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END
        if (isAtEnd.current) resting.current ??= setTimeout(rested, REST_MS)
      }}
    >
      <div class="chat-column">
        {hasOlder && <ShowOlder older={{ ...paging, loaded, load: () => void onOlder(holdPlace) }} />}
        {why && (
          <Banner tone={Tone.Danger} role="alert">
            Couldn’t read the chat: {why}
          </Banner>
        )}
        {children}
      </div>
    </div>
  )
}
