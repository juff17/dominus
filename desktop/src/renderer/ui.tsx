import type { ComponentChildren, RefObject } from 'preact'
import { createPortal } from 'preact/compat'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { type Question, type Reply, messageOf, say } from './api.ts'

export const ICON = {
  hub: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2.5V9M12 15v6.5M2.5 12H9M15 12h6.5',
  grid: 'M4 4h7v9H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 15h7v5H4z',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  grow: 'M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7',
  shrink: 'M20 10h-6V4M4 14h6v6M14 10l7-7M10 14l-7 7',
  resize: 'M20 8L8 20M20 15l-5 5',
  board: 'M3 4h5v16H3zM10 4h5v10h-5zM17 4h4v7h-4z',
  session: 'M3 5h18v14H3zM7 10l3 2.5L7 15M12 15h5',
  monitors: 'M3 12h4l2.5-6 5 12 2.5-6h4',
  logs: 'M4 5h16M4 9h11M4 13h16M4 17h8',
  eye: 'M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  split: 'M3.5 5h17v14h-17zM12 5v14',
  down: 'M6 9l6 6 6-6',
  up: 'M6 15l6-6 6 6',
  right: 'M9 6l6 6-6 6',
  left: 'M15 6l-6 6 6 6',
  stepLeft: 'M19 12H5M11 6l-6 6 6 6',
  stepRight: 'M5 12h14M13 6l6 6-6 6',
  stepUp: 'M12 19V5M6 11l6-6 6 6',
  stepDown: 'M12 5v14M6 13l6 6 6-6',
  minus: 'M5 12h14',
  external: 'M7 17L17 7M9 7h8v8',
  approvals: 'M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6zM8.5 12l2.5 2.5 4.5-5',
  tickets: 'M3 6h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4zM15 6v12',
  todo: 'M10 6h10M10 12h10M10 18h10M4 6l1.2 1.2L7.5 5M4 12l1.2 1.2L7.5 11M4 18h3',
  diagrams: 'M3 4h7v5H3zM14 15h7v5h-7zM6.5 9v4h11v2',
  automations: 'M13 3L5 14h6l-1 7 8-11h-6z',
  settings: 'M10.05 4.97L10.5 2.52A9.6 9.6 0 0 1 13.5 2.52L13.95 4.97A7.3 7.3 0 0 1 15.59 5.65L17.64 4.23A9.6 9.6 0 0 1 19.77 6.36L18.35 8.41A7.3 7.3 0 0 1 19.03 10.05L21.48 10.5A9.6 9.6 0 0 1 21.48 13.5L19.03 13.95A7.3 7.3 0 0 1 18.35 15.59L19.77 17.64A9.6 9.6 0 0 1 17.64 19.77L15.59 18.35A7.3 7.3 0 0 1 13.95 19.03L13.5 21.48A9.6 9.6 0 0 1 10.5 21.48L10.05 19.03A7.3 7.3 0 0 1 8.41 18.35L6.36 19.77A9.6 9.6 0 0 1 4.23 17.64L5.65 15.59A7.3 7.3 0 0 1 4.97 13.95L2.52 13.5A9.6 9.6 0 0 1 2.52 10.5L4.97 10.05A7.3 7.3 0 0 1 5.65 8.41L4.23 6.36A9.6 9.6 0 0 1 6.36 4.23L8.41 5.65A7.3 7.3 0 0 1 10.05 4.97zM15 12a3 3 0 1 0 -6 0a3 3 0 1 0 6 0z',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12.5l4.5 4.5L19 7',
  folder: 'M3 6h7l2 2h9v11H3z',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  copy: 'M9 9h11v11H9zM15 9V4H4v11h5',
  shield: 'M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6z',
  lock: 'M5 11h14v9H5zM8 11V8a4 4 0 0 1 8 0v3',
  note: 'M4 5h16v11H10l-4 3.5V16H4zM8 9h8M8 12.5h5',
  terminal: 'M4 6l6 6-6 6M12 18h8',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5',
  pr: 'M6 8v12M6 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4M18 16V9a3 3 0 0 0-3-3h-4M18 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4',
  stop: 'M5.5 5.5h13v13h-13z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6',
  panel: 'M4 5h16v14H4zM15 5v14',
  tree: 'M4 5h16v14H4zM9 5v14',
  update: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 16V8M8.5 11.5L12 8l3.5 3.5',
  popOut: 'M14 4h6v6M20 4l-9 9M18 14v5H5V6h5',
  back: 'M20 5v6a3 3 0 0 1-3 3H5M9 10l-4 4 4 4',
  windows: 'M8 8h12v11H8zM4 15V5h12',
  clock: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  spinner: 'M12 3a9 9 0 1 0 9 9',
}

export function Icon({ d, size = 18, width = 1.8, color = 'currentColor' }: { d: string; size?: number; width?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ flexShrink: 0, fill: 'none', stroke: color, strokeWidth: width, strokeLinecap: 'round', strokeLinejoin: 'round' }}>
      <path d={d} />
    </svg>
  )
}

export const Chevron = ({ up, isShut, size = 14 }: { up?: boolean; isShut?: boolean; size?: number }) => <Icon d={isShut ? ICON.right : up ? ICON.up : ICON.down} size={size} width={2} />

// A bar that doesn't fit becomes a menu. The bar stays laid out, hidden, so it keeps the space it
// would take and tells when it fits again.
export function Seg<T extends string>({ label, value, options, onChange, names, blocked }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void; names?: Partial<Record<T, string>>; blocked?: Partial<Record<T, string>> }) {
  const bar = useRef<HTMLDivElement>(null)
  const isFolded = useRef(false)
  const [folded, setFolded] = useState(false)
  const fit = () => {
    const el = bar.current
    if (!el) return
    const over = el.scrollWidth > el.clientWidth + 1
    if (over === isFolded.current) return
    isFolded.current = over
    setFolded(over)
  }
  useLayoutEffect(fit)
  useEffect(() => {
    if (!bar.current) return
    const watch = new ResizeObserver(fit)
    watch.observe(bar.current)
    return () => watch.disconnect()
  }, [])
  return (
    <div class="seg-fit">
      <div ref={bar} class="box seg-bar" role="radiogroup" aria-label={label} aria-hidden={folded || undefined}>
        {options.map(o => (
          // biome-ignore lint/a11y/useSemanticElements: a segmented control: buttons with role radio, as WAI-ARIA describes, styled as one bar
          <button type="button" key={o} class="seg" role="radio" aria-checked={o === value} disabled={blocked?.[o] !== undefined} title={blocked?.[o]} tabIndex={folded ? -1 : undefined} onClick={() => onChange(o)}>
            {names?.[o] ?? o}
          </button>
        ))}
      </div>
      {folded && (
        <select class="field seg-menu" aria-label={label} value={value} onChange={e => onChange((e.target as HTMLSelectElement).value as T)}>
          {options.map(o => (
            <option key={o} value={o} disabled={blocked?.[o] !== undefined}>
              {names?.[o] ?? o}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}

// Options that don't fit on one line stack into a column. A hidden one-line copy keeps the width
// the line would take, so it can tell when the line fits again.
const sayOption = (o: string): string => (o === 'xhigh' ? 'Extra high' : /^[a-z]+([A-Z][a-z]+)*$/.test(o) ? o[0].toUpperCase() + o.slice(1).replace(/[A-Z]/g, c => ` ${c.toLowerCase()}`) : o)

export function Radios<T extends string>({ label, value, options, onChange, names, end = false }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void; names?: Partial<Record<T, string>>; end?: boolean }) {
  const group = useId()
  const line = useRef<HTMLDivElement>(null)
  const isStacked = useRef(false)
  const [stacked, setStacked] = useState(false)
  const fit = () => {
    const el = line.current
    if (!el) return
    const over = el.scrollWidth > el.clientWidth + 1
    if (over === isStacked.current) return
    isStacked.current = over
    setStacked(over)
  }
  useLayoutEffect(fit)
  useEffect(() => {
    if (!line.current) return
    const watch = new ResizeObserver(fit)
    watch.observe(line.current)
    return () => watch.disconnect()
  }, [])
  return (
    <div class="radios-fit">
      <div ref={line} class="radios radios-line" aria-hidden="true">
        {options.map(o => (
          <span key={o} class="radio">
            <span class="radio-dot" />
            {sayOption(names?.[o] ?? o)}
          </span>
        ))}
      </div>
      <div class={['radios', end && 'radios-end', stacked && 'radios-stacked'].filter(Boolean).join(' ')} role="radiogroup" aria-label={label}>
        {options.map(o => (
          <label key={o} class="radio">
            <input type="radio" name={group} value={o} checked={o === value} onChange={() => onChange(o)} />
            {sayOption(names?.[o] ?? o)}
          </label>
        ))}
      </div>
    </div>
  )
}

// A short list is radio buttons. Model, mode, effort and a list of 5 or more are a dropdown.
export function Pick<T extends string>({ label, value, options, onChange, names, menu, end }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void; names?: Partial<Record<T, string>>; menu?: boolean; end?: boolean }) {
  if (!(menu ?? options.length >= 5)) return <Radios label={label} value={value} options={options} names={names} onChange={onChange} end={end} />
  return (
    <select class="field" aria-label={label} value={value} onChange={e => onChange((e.target as HTMLSelectElement).value as T)}>
      {options.map(o => (
        <option key={o} value={o}>
          {sayOption(names?.[o] ?? o)}
        </option>
      ))}
    </select>
  )
}

export function Switch({ label, on, onChange, children, disabled, title }: { label: string; on: boolean; onChange: (v: boolean) => void; children?: ComponentChildren; disabled?: boolean; title?: string }) {
  return (
    <button type="button" class="switch" role="switch" aria-checked={on} aria-label={label} disabled={disabled} title={title} onClick={() => onChange(!on)}>
      <span class="track">
        <span class="knob" />
      </span>
      {children}
    </button>
  )
}

export const HIGH_CONTEXT = 80

export function Ring({ pct, size = 16, stroke = 2.5 }: { pct: number; size?: number; stroke?: number }) {
  const r = (size - stroke) / 2 - 0.5
  const c = 2 * Math.PI * r
  const p = Math.max(0, Math.min(100, Math.round(pct)))
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Context ${p}% used`}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--raised)" stroke-width={stroke} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={p >= HIGH_CONTEXT ? 'var(--warn)' : 'var(--info)'} stroke-width={stroke} stroke-linecap="round" stroke-dasharray={`${(c * p) / 100} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
  )
}

export function Search({ label, value, onInput, placeholder, width }: { label: string; value: string; onInput: (v: string) => void; placeholder?: string; width?: number }) {
  return (
    <label class="field" style={width ? { width } : undefined}>
      <Icon d={ICON.search} size={14} width={2} />
      <input aria-label={label} placeholder={placeholder ?? label} value={value} onInput={e => onInput((e.target as HTMLInputElement).value)} />
    </label>
  )
}

export function Empty({ children, isSmall }: { children: ComponentChildren; isSmall?: boolean }) {
  return <div class={isSmall ? 'empty small' : 'empty'}>{children}</div>
}

export function Hit({ text, q }: { text: string; q: string }) {
  const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1
  if (i < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, i)}
      <span class="hit">{text.slice(i, i + q.length)}</span>
      {text.slice(i + q.length)}
    </>
  )
}

export type Pasted = { n: number; path: string; url: string }

export const ImageFor = { Agent: 'agent', Todo: 'todo', Ticket: 'ticket', Comment: 'comment' } as const
export type ImageFor = (typeof ImageFor)[keyof typeof ImageFor]
export async function pastedImages(e: ClipboardEvent, forWhat: ImageFor): Promise<{ path: string; url: string }[]> {
  const files = Array.from(e.clipboardData?.items ?? []).flatMap(item => {
    const f = item.type.startsWith('image/') ? item.getAsFile() : null
    return f ? [{ f, type: item.type }] : []
  })
  if (files.length) e.preventDefault()
  const out: { path: string; url: string }[] = []
  for (const { f, type } of files) {
    const bytes = new Uint8Array(await f.arrayBuffer())
    const r = await window.dominus.upload(`/v1/images?for=${forWhat}`, bytes, type)
    if (r.status === 201) out.push({ path: (r.body as { path: string }).path, url: URL.createObjectURL(f) })
    else say({ isOk: false, message: `The image wasn’t added: ${messageOf(r as Reply).message}` })
  }
  return out
}

export function usePasted(forWhat: ImageFor) {
  const [images, setImages] = useState<Pasted[]>([])
  const last = useRef(0)
  const live = useRef(images)
  live.current = images
  useEffect(() => () => live.current.forEach(i => URL.revokeObjectURL(i.url)), [])
  const paste = async (e: ClipboardEvent): Promise<Pasted[]> => {
    const got = await pastedImages(e, forWhat)
    const added = got.map((g, k) => ({ ...g, n: last.current + k + 1 }))
    last.current += got.length
    if (added.length) setImages(i => [...i, ...added])
    return added
  }
  const remove = (n: number) => {
    const gone = live.current.find(i => i.n === n)
    if (gone) URL.revokeObjectURL(gone.url)
    setImages(i => i.filter(x => x.n !== n))
  }
  const clear = () => {
    live.current.forEach(i => URL.revokeObjectURL(i.url))
    setImages([])
  }
  return { images, paste, remove, clear }
}

export function Thumbs({ images, remove }: { images: readonly Pasted[]; remove: (n: number) => void }) {
  const [open, setOpen] = useState<Pasted | null>(null)
  if (!images.length) return null
  return (
    <div class="thumbs" data-testid="thumbs">
      {images.map(im => (
        <div key={im.n} class="thumb">
          <button type="button" class="thumb-open" aria-label={`Open Image #${im.n}`} title={im.path.split('/').pop()} onClick={() => setOpen(im)}>
            <img src={im.url} alt="" />
          </button>
          <button type="button" class="thumb-x" aria-label={`Remove Image #${im.n}`} onClick={() => remove(im.n)}>
            <Icon d={ICON.close} size={10} width={2.6} />
          </button>
        </div>
      ))}
      {open && <ImageView image={open} close={() => setOpen(null)} />}
    </div>
  )
}

function ImageView({ image, close }: { image: Pasted; close: () => void }) {
  return createPortal(
    <>
      <Scrim close={close} />
      <div role="dialog" aria-modal="true" aria-label={`Image #${image.n}`} class="dialog centered image-dialog">
        <header>
          <h2 class="grow">
            Image #{image.n} <span class="sub mono">{image.path.split('/').pop()}</span>
          </h2>
          <button type="button" class="icon-btn" aria-label="Close" ref={autoFocus} onClick={close}>
            <Icon d={ICON.close} size={14} width={2.2} />
          </button>
        </header>
        <img src={image.url} alt={`Pasted #${image.n}`} />
      </div>
    </>,
    document.body,
  )
}

const isListOpen = (e: KeyboardEvent): boolean => Boolean((e.target as HTMLElement | null)?.closest('select:open'))

export function Scrim({ close }: { close: () => void }) {
  const me = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const scrims = document.querySelectorAll('.scrim')
      if (scrims[scrims.length - 1] !== me.current) return
      if (e.key === 'Escape' && !isListOpen(e)) close()
      if (e.key !== 'Tab') return
      const dialogs = document.querySelectorAll<HTMLElement>('[role=dialog], [role=alertdialog]')
      const dialog = dialogs[dialogs.length - 1]
      if (!dialog) return
      const stops = [...dialog.querySelectorAll<HTMLElement>('button, input, textarea, select, a[href], [tabindex]')].filter(el => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0)
      if (!stops.length) return
      const at = stops.indexOf(document.activeElement as HTMLElement)
      if (at === -1 && document.activeElement !== dialog && dialog.contains(document.activeElement)) return
      const to = e.shiftKey ? (at <= 0 ? stops.length - 1 : -1) : at === -1 || at === stops.length - 1 ? 0 : -1
      if (to === -1) return
      e.preventDefault()
      stops[to].focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])
  return <button type="button" class="scrim" ref={me} aria-label="Close" tabIndex={-1} onClick={close} />
}

export function AskDialog({ q }: { q: Question }) {
  const [remember, setRemember] = useState(false)
  return (
    <>
      <Scrim close={() => q.answer(false)} />
      <div role="alertdialog" aria-modal="true" aria-label="Confirm" class="dialog centered ask">
        <p>{q.text}</p>
        <div class="ask-foot">
          {q.skip && (
            <label class="check" title={`Settings › ${q.skip === 'hub.askStopMonitor' ? 'Monitors' : 'Hub'} turns it back on`}>
              <input type="checkbox" checked={remember} onChange={e => setRemember((e.target as HTMLInputElement).checked)} />
              Don’t ask again
            </label>
          )}
          <button type="button" class="b b-line" onClick={() => q.answer(false)}>
            Cancel
          </button>
          <button type="button" class={q.isDanger ? 'b b-danger' : 'b b-fill'} ref={autoFocus} onClick={() => q.answer(true, remember)}>
            {q.yes}
          </button>
        </div>
      </div>
    </>
  )
}

export function useEscape(close: () => void): void {
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || isListOpen(e) || document.querySelector('.scrim') || (e.target as HTMLElement | null)?.closest('.xterm')) return
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])
}

const KEEPS_PANEL_OPEN = '[data-keeps-panel], .titlebar, .termpanel, .toasts, .scrim, [role=dialog], [role=alertdialog]'

export function useClickAway(panel: RefObject<HTMLElement | null>, isOpen: boolean, close: () => void): void {
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    if (!isOpen) return
    let isPressInside = false
    const isInside = (e: Event) => panel.current !== null && e.composedPath().includes(panel.current)
    const onPress = (e: PointerEvent) => {
      isPressInside = isInside(e)
    }
    const onClick = (e: MouseEvent) => {
      const isFromInside = isPressInside || isInside(e)
      isPressInside = false
      if (isFromInside || (e.target instanceof Element && e.target.closest(KEEPS_PANEL_OPEN))) return
      latest.current()
    }
    window.addEventListener('pointerdown', onPress, true)
    window.addEventListener('click', onClick, true)
    return () => {
      window.removeEventListener('pointerdown', onPress, true)
      window.removeEventListener('click', onClick, true)
    }
  }, [isOpen])
}

export function autoFocus(el: HTMLElement | null): void {
  el?.focus()
}
