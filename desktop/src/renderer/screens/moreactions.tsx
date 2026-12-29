import { useEffect, useRef, useState } from 'preact/hooks'
import { useDom } from '../effects.ts'
import { Tone } from '../states.ts'
import { ICON, Icon } from '../icons.tsx'
import { Button, IconButton } from '../button.tsx'

export type MoreAction = { label: string; short: string; icon: string; sub?: string; isExternal?: boolean; disabled?: boolean; isDanger?: boolean; onClick: () => void }

export function MoreActions({ links, last, isFolded }: { links: MoreAction[]; last?: MoreAction; isFolded?: boolean }) {
  const [isOpen, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useDom(menu, el => el.showPopover(), [isOpen])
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
  if (all.length === 1 && !isFolded) {
    const [only] = all
    return (
      <Button kind={only.isDanger ? 'danger' : undefined} disabled={only.disabled} onClick={only.onClick}>
        {only.short}
        {only.isExternal && <Icon d={ICON.external} size={12} width={2.2} />}
      </Button>
    )
  }
  const item = (a: MoreAction) => (
    <button
      type="button"
      key={a.label}
      class={`menu-opt${a.isDanger ? ' in-tone' : ''}`}
      role="menuitem"
      disabled={a.disabled}
      onClick={() => {
        setOpen(false)
        a.onClick()
      }}
      data-tone={a.isDanger ? Tone.Danger : undefined}
    >
      <Icon d={a.icon} size={14} width={2} color={a.isDanger ? undefined : 'var(--sub)'} />
      <span class="menu-two">
        <span class="ellipsis">{a.label}</span>
        {a.sub && <span class="sub ellipsis">{a.sub}</span>}
      </span>
      {a.isExternal && <Icon d={ICON.external} size={12} width={2.2} color="var(--sub)" />}
    </button>
  )
  return (
    <span ref={box} class="more-actions">
      <IconButton icon={ICON.more} ref={toggle} aria-haspopup="menu" aria-expanded={isOpen} label="More actions" onClick={() => setOpen(o => !o)} />
      {isOpen && (
        <div ref={menu} popover="manual" class="menu more-menu" role="menu" aria-label="More actions">
          {links.map(item)}
          {last && links.length > 0 && <span class="rule" />}
          {last && item(last)}
        </div>
      )}
    </span>
  )
}
