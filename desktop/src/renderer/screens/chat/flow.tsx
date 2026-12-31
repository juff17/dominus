import type { ComponentChildren } from 'preact'
import { useRef } from 'preact/hooks'
import { useDom } from '../../effects.ts'
import { ShowOlder } from '../../paging.tsx'
import { Banner } from '../../parts.tsx'
import { Tone } from '../../states.ts'
import type { Talking } from './talk.ts'

const NEAR_END = 60

type FlowProps = { label: string; isHidden?: boolean; hasOlder: boolean; why: string; paging: Talking['paging']; loaded: number; onOlder: Talking['older']; follows: readonly unknown[]; children: ComponentChildren }

export function Flow({ label, isHidden = false, hasOlder, why, paging, loaded, onOlder, follows, children }: FlowProps) {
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
  return (
    <div
      ref={flow}
      class="chat-flow"
      role="log"
      aria-label={label}
      hidden={isHidden}
      onScroll={e => {
        const el = e.currentTarget
        if (el.clientHeight) isAtEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END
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
