import { useEffect, useRef, useState } from 'preact/hooks'
import { ICON, Icon } from '../ui.tsx'

export type MoreAction = { label: string; short: string; icon: string; sub?: string; end?: string; disabled?: boolean; isDanger?: boolean; onClick: () => void }

export function MoreActions({ links, last }: { links: MoreAction[]; last?: MoreAction }) {
  const [isOpen, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!isOpen) return
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      toggle.current?.focus()
    }
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', esc)
    }
  }, [isOpen])
  const all = last ? [...links, last] : links
  if (!all.length) return null
  if (all.length === 1) {
    const [only] = all
    return (
      <button type="button" class={`b ${only.isDanger ? 'b-danger' : 'b-line'}`} disabled={only.disabled} onClick={only.onClick}>
        {only.short}
      </button>
    )
  }
  const item = (a: MoreAction) => (
    <button
      type="button"
      key={a.label}
      class="cd-opt"
      role="menuitem"
      disabled={a.disabled}
      onClick={() => {
        setOpen(false)
        a.onClick()
      }}
      style={{ alignItems: 'center', color: a.isDanger ? 'var(--red)' : undefined }}
    >
      <Icon d={a.icon} size={14} width={2} color={a.isDanger ? 'var(--red)' : 'var(--subtext0)'} />
      <span class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <span class="ellipsis">{a.label}</span>
        {a.sub && (
          <span class="sub ellipsis" style={{ fontSize: 11.5 }}>
            {a.sub}
          </span>
        )}
      </span>
      {a.end && (
        <span class="sub" style={{ fontSize: 12 }}>
          {a.end}
        </span>
      )}
    </button>
  )
  return (
    <span ref={box} class="more-actions">
      <button ref={toggle} type="button" class="b b-line" aria-haspopup="menu" aria-expanded={isOpen} aria-label="More actions" title="More actions" onClick={() => setOpen(o => !o)}>
        <Icon d={ICON.more} size={14} width={4} />
      </button>
      {isOpen && (
        <div class="cd-menu" role="menu" aria-label="More actions">
          {links.map(item)}
          {last && links.length > 0 && <span class="rule" />}
          {last && item(last)}
        </div>
      )}
    </span>
  )
}
