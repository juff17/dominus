import { useRef, useState } from 'preact/hooks'
import { Button, IconButton, classes } from '../button.tsx'
import { useAdjust, useDom, useSync } from '../effects.ts'
import { Chevron, ICON } from '../icons.tsx'
import { CloseButton, Tabs } from '../parts.tsx'
import { fitTabs } from '../tabfit.ts'
import type { Panel } from '../termtabs.ts'
import { useEscape } from '../ui.tsx'

type Acts = { pick: (id: string) => void; close: (id: string) => void; add: () => void }

function TermList({ at, terms, pick, close }: Pick<Panel, 'at' | 'terms'> & Omit<Acts, 'add'>) {
  const [isOpen, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const shut = () => {
    if (!isOpen) return
    toggle.current?.focus()
    setOpen(false)
  }
  useEscape(shut)
  useSync(() => {
    if (!isOpen) return null
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('mousedown', away, true)
    return () => window.removeEventListener('mousedown', away, true)
  }, [isOpen])
  useDom(menu, el => el.querySelector<HTMLElement>('[aria-checked=true]')?.focus(), [isOpen])
  return (
    <span ref={box} class="term-list">
      <Button size="small" ref={toggle} aria-haspopup="menu" aria-expanded={isOpen} aria-label={`All ${terms.length} terminals`} title="All terminals" onClick={() => setOpen(o => !o)}>
        {terms.length}
        <Chevron size={12} />
      </Button>
      {isOpen && (
        <div ref={menu} class="menu" role="menu" aria-label="All terminals">
          {terms.map(t => (
            <div key={t.id} class="x-row has-x" role="presentation">
              <button
                type="button"
                class="menu-opt"
                role="menuitemradio"
                aria-checked={t.id === at}
                title={t.name}
                onClick={() => {
                  shut()
                  pick(t.id)
                }}
              >
                <span class="ellipsis">{t.name}</span>
              </button>
              <span class="row-x">
                <CloseButton
                  isSmall
                  label={`Close ${t.name}`}
                  onClick={() => {
                    if (menu.current?.contains(document.activeElement)) toggle.current?.focus()
                    close(t.id)
                  }}
                />
              </span>
            </div>
          ))}
        </div>
      )}
    </span>
  )
}

export function TermBar({ isOpen, at, terms, pick, close, add }: Panel & Acts) {
  const bar = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [first, setFirst] = useState(0)
  useDom(
    bar,
    el => {
      const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
      ro.observe(el)
      return () => ro.disconnect()
    },
    [],
  )
  const fit = fitTabs(
    terms.length,
    terms.findIndex(t => t.id === at),
    first,
    width,
  )
  useAdjust(() => setFirst(fit.first), [fit.first])
  return (
    <div ref={bar} class={classes('term-tabs', fit.isTight && 'tight')} role="toolbar" aria-label="Terminal tabs" onMouseDown={e => e.preventDefault()}>
      <Tabs label="Terminals" at={at} tabs={terms.slice(fit.first, fit.first + fit.count)} onPick={pick} onClose={close} />
      {fit.isTight && isOpen && <TermList at={at} terms={terms} pick={pick} close={close} />}
      <IconButton icon={ICON.plus} label="New terminal" onClick={add} />
    </div>
  )
}
