import { useRef, useState } from 'preact/hooks'
import { useDom, useSync } from './effects.ts'
import { placeTip } from './tipplace.ts'
import { type Tip, watchTitles } from './titlewatch.ts'

export function Tips() {
  const [tip, setTip] = useState<Tip | null>(null)
  const me = useRef<HTMLDivElement>(null)
  useSync(() => watchTitles(setTip), [])
  useDom(
    me,
    el => {
      if (!tip) return
      el.showPopover()
      const { left, top } = placeTip(tip.of, tip.pointerX, el.getBoundingClientRect(), { width: innerWidth, height: innerHeight })
      el.style.left = `${left}px`
      el.style.top = `${top}px`
      return () => el.hidePopover()
    },
    [tip],
  )
  return (
    tip && (
      <div ref={me} popover="manual" role="tooltip" class="title-tip" data-testid="title-tip">
        {tip.text}
      </div>
    )
  )
}
