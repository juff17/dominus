import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { EVEN, Fold, type Split, percentOf, savedShare, splitAt, stepped, wholeHeight } from './split-model.ts'
import type { Tone } from './states.ts'
import { Dot, Pill } from './parts.tsx'
import { ICON, Icon } from './icons.tsx'
import { IconButton } from './button.tsx'

const GAP = 14

export type Pane = { name: string; sub?: ComponentChildren; isWorking?: boolean; count?: number; last: string; dot?: Tone; body: ComponentChildren }

function Head({ p, isAlone, onAlone }: { p: Pane; isAlone: boolean; onAlone: () => void }) {
  const label = isAlone ? 'Show both' : `${p.name} only`
  return (
    <header>
      {p.dot && <Dot tone={p.dot} />}
      <h2>{p.name}</h2>
      {Boolean(p.count) && <Pill>{p.count}</Pill>}
      <span class="ellipsis grow sub">
        <span class={p.isWorking ? 'ellipsis shimmer' : undefined}>{p.sub}</span>
      </span>
      <IconButton icon={isAlone ? ICON.shrink : ICON.grow} label={label} onClick={onAlone} />
    </header>
  )
}

function Folded({ p, icon, onOpen }: { p: Pane; icon: string; onOpen: () => void }) {
  return (
    <button type="button" class="split-fold" aria-label={`Show ${p.name}`} aria-expanded={false} onClick={onOpen}>
      {p.dot && <Dot tone={p.dot} />}
      <b>{p.name}</b>
      <span class="ellipsis grow sub">{p.last}</span>
      <Icon d={icon} size={14} width={2} />
    </button>
  )
}

export function SplitPanes({ id, isFitted = false, top, bottom, fold, onFold }: { id: string; isFitted?: boolean; top: Pane; bottom: Pane; fold: Fold; onFold: (f: Fold) => void }) {
  const key = `dominus.split.${id}`
  const start = isFitted ? null : EVEN
  const [picked, setPicked] = useState(() => savedShare(localStorage.getItem(key), start))
  const [fitted, setFitted] = useState(EVEN)
  const share = picked ?? fitted
  const isFitting = picked === null && fold === Fold.None
  const box = useRef<HTMLDivElement>(null)
  const topPane = useRef<HTMLElement>(null)
  const now = useRef<Split>({ share, fold })
  now.current = { share, fold }
  const room = () => (box.current?.clientHeight ?? 0) - GAP
  const set = (s: Split) => {
    if (s.share !== now.current.share) {
      setPicked(s.share)
      localStorage.setItem(key, String(s.share))
    }
    if (s.fold !== now.current.fold) onFold(s.fold)
    now.current = s
  }
  const reset = () => {
    setPicked(start)
    localStorage.removeItem(key)
    onFold(Fold.None)
  }
  useLayoutEffect(() => {
    const [b, t] = [box.current, topPane.current]
    if (!isFitting || !b || !t) return
    const measure = () => {
      if (room() > 0) setFitted(t.offsetHeight / room())
    }
    const ro = new ResizeObserver(measure)
    ro.observe(b)
    ro.observe(t)
    measure()
    return () => ro.disconnect()
  }, [isFitting])
  const drag = (e: PointerEvent) => {
    const el = e.currentTarget as HTMLElement
    const from = box.current?.getBoundingClientRect().top ?? 0
    el.setPointerCapture(e.pointerId)
    const move = (m: PointerEvent) => set(splitAt(m.clientY - from - GAP / 2, room(), now.current))
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    set(stepped(e.key === 'ArrowUp' ? -1 : 1, room(), now.current))
  }
  const both = () => onFold(Fold.None)
  return (
    <div ref={box} class="split">
      {fold === Fold.Top ? (
        <Folded p={top} icon={ICON.down} onOpen={both} />
      ) : (
        <section ref={topPane} class={`split-pane top ${isFitting ? 'fitted' : ''}`} aria-label={top.name} style={isFitting ? undefined : { flexGrow: fold === Fold.Bottom ? 1 : share }}>
          <Head p={top} isAlone={fold === Fold.Bottom} onAlone={() => onFold(fold === Fold.Bottom ? Fold.None : Fold.Bottom)} />
          {isFitting ? <p class="split-line ellipsis">{top.last}</p> : top.body}
        </section>
      )}
      <hr class="split-grip" aria-orientation="horizontal" aria-label={`Share the space between ${top.name} and ${bottom.name}`} aria-valuenow={percentOf({ share, fold })} tabIndex={0} onPointerDown={drag} onDblClick={reset} onKeyDown={onKeyDown} />
      {fold === Fold.Bottom ? (
        <Folded p={bottom} icon={ICON.up} onOpen={both} />
      ) : (
        <section class="split-pane bottom" aria-label={bottom.name} style={{ flexGrow: fold === Fold.Top || isFitting ? 1 : 1 - share }}>
          <Head p={bottom} isAlone={fold === Fold.Top} onAlone={() => onFold(fold === Fold.Top ? Fold.None : Fold.Top)} />
          {bottom.body}
        </section>
      )}
    </div>
  )
}

export function WholeRows({ children }: { children: ComponentChildren }) {
  const outer = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const [o, l, i] = [outer.current, list.current, inner.current]
    if (!o || !l || !i) return
    const fit = () => {
      const top = i.getBoundingClientRect().top
      const bottoms = [...i.querySelectorAll('[data-row]')].map(r => r.getBoundingClientRect().bottom - top)
      const height = l.scrollTop > 0 ? o.clientHeight : wholeHeight(bottoms, o.clientHeight)
      l.style.height = `${height}px`
    }
    const ro = new ResizeObserver(fit)
    ro.observe(o)
    ro.observe(i)
    l.addEventListener('scroll', fit)
    fit()
    return () => {
      ro.disconnect()
      l.removeEventListener('scroll', fit)
    }
  }, [])
  return (
    <div ref={outer} class="split-rows">
      <div ref={list}>
        <div ref={inner}>{children}</div>
      </div>
    </div>
  )
}
