import type { ComponentChildren, RefObject } from 'preact'
import { createPortal } from 'preact/compat'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { KeptForm } from './keptform.ts'
import { hitsIn } from '../../../backend/core/find.ts'
import { type Question, messageOf, say } from './api.ts'
import { upload } from './endpoints.ts'
import { Button, IconButton } from './button.tsx'
import { ICON, Icon } from './icons.tsx'
import { Tone, colorOf } from './states.ts'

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

const sayOption = (o: string): string => (o === 'xhigh' ? 'Extra high' : /^[a-z]+([A-Z][a-z]+)*$/.test(o) ? o[0].toUpperCase() + o.slice(1).replace(/[A-Z]/g, c => ` ${c.toLowerCase()}`) : o)

function Radios<T extends string>({ label, value, options, onChange, names, end = false }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void; names?: Partial<Record<T, string>>; end?: boolean }) {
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
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border)" stroke-width={stroke} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={colorOf(p >= HIGH_CONTEXT ? Tone.Warn : Tone.Info)} stroke-width={stroke} stroke-linecap="round" stroke-dasharray={`${(c * p) / 100} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
  )
}

export function Search({ label, value, onInput, placeholder, width, isFocused }: { label: string; value: string; onInput: (v: string) => void; placeholder?: string; width?: number; isFocused?: boolean }) {
  return (
    <label class="field" style={width ? { width } : undefined}>
      <Icon d={ICON.search} size={14} width={2} />
      <input ref={isFocused ? autoFocus : undefined} aria-label={label} placeholder={placeholder ?? label} value={value} onInput={e => onInput((e.target as HTMLInputElement).value)} />
    </label>
  )
}

export function Empty({ children, isSmall, isLate }: { children: ComponentChildren; isSmall?: boolean; isLate?: boolean }) {
  return <div class={`empty${isSmall ? ' small' : ''}${isLate ? ' late' : ''}`}>{children}</div>
}

export function Hit({ text, q }: { text: string; q: string }) {
  return (
    <>
      {hitsIn(text, q).map((m, i) =>
        m.isHit ? (
          <span key={i} class="hit">
            {m.text}
          </span>
        ) : (
          m.text
        ),
      )}
    </>
  )
}

export type Pasted = { n: number; path: string; url: string }
export type Pictures = { images: readonly Pasted[]; isAdding: boolean; paste: (e: ClipboardEvent) => Promise<Pasted[]>; add: (files: readonly File[]) => Promise<Pasted[]>; remove: (n: number) => void; clear: () => void; take: () => readonly Pasted[]; putBack: (images: readonly Pasted[]) => void }

export const numbered = (images: readonly Pasted[]): { n: number; path: string }[] => images.map(({ path }, i) => ({ n: i + 1, path }))

export const forget = (images: readonly Pasted[]): void => images.forEach(i => URL.revokeObjectURL(i.url))

export const ImageFor = { Agent: 'agent', Todo: 'todo', Ticket: 'ticket', Comment: 'comment' } as const
export type ImageFor = (typeof ImageFor)[keyof typeof ImageFor]
export async function pastedImages(e: ClipboardEvent, forWhat: ImageFor): Promise<{ path: string; url: string }[]> {
  const files = Array.from(e.clipboardData?.items ?? []).flatMap(item => {
    const f = item.type.startsWith('image/') ? item.getAsFile() : null
    return f ? [{ f, type: item.type }] : []
  })
  if (files.length) e.preventDefault()
  return savedImages(files, forWhat)
}

async function savedImages(files: readonly { f: File; type: string }[], forWhat: ImageFor): Promise<{ path: string; url: string }[]> {
  const out: { path: string; url: string }[] = []
  for (const { f, type } of files) {
    const bytes = new Uint8Array(await f.arrayBuffer())
    const r = await upload('POST /v1/images', { for: forWhat }, bytes, type)
    if (r.status === 201) out.push({ path: r.body.path, url: URL.createObjectURL(f) })
    else say({ isOk: false, message: `The image wasn’t added: ${messageOf(r).message}` })
  }
  return out
}

type Shelf = { images: readonly Pasted[]; now: () => readonly Pasted[]; change: (to: (was: readonly Pasted[]) => readonly Pasted[]) => void }

export function usePastedOn(forWhat: ImageFor, { images, now, change }: Shelf): Pictures {
  const [adding, setAdding] = useState(0)
  const last = useRef(0)
  const keep = (got: readonly { path: string; url: string }[]): Pasted[] => {
    const from = Math.max(last.current, ...now().map(i => i.n))
    const added = got.map((g, k) => ({ ...g, n: from + k + 1 }))
    last.current = from + got.length
    if (added.length) change(i => [...i, ...added])
    return added
  }
  const whileAdding = async (work: Promise<{ path: string; url: string }[]>): Promise<Pasted[]> => {
    setAdding(n => n + 1)
    try {
      return keep(await work)
    } finally {
      setAdding(n => n - 1)
    }
  }
  const paste = (e: ClipboardEvent) => whileAdding(pastedImages(e, forWhat))
  const add = (files: readonly File[]) => whileAdding(savedImages(files.map(f => ({ f, type: f.type })), forWhat))
  const remove = (n: number) => {
    const gone = now().find(i => i.n === n)
    if (gone) URL.revokeObjectURL(gone.url)
    change(i => i.filter(x => x.n !== n))
  }
  const take = () => {
    const taken = now()
    change(() => [])
    return taken
  }
  const clear = () => forget(take())
  const putBack = (taken: readonly Pasted[]) => change(i => [...taken, ...i])
  return { images, isAdding: adding > 0, paste, add, remove, clear, take, putBack }
}

export function useKeptForm(form: Omit<KeptForm, 'id' | 'pick' | 'picks'>, forWhat: ImageFor): { text: string; pictures: Pictures } {
  form.useChanges()
  return { text: form.text(), pictures: usePastedOn(forWhat, { images: form.images(), now: form.images, change: form.change }) }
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
          <IconButton icon={ICON.close} label="Close" ref={autoFocus} onClick={close} />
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
          <Button onClick={() => q.answer(false)}>
            Cancel
          </Button>
          <Button kind={q.isDanger ? 'danger' : 'main'} ref={autoFocus} onClick={() => q.answer(true, remember)}>
            {q.yes}
          </Button>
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

const KEEPS_PANEL_OPEN = '[data-keeps-panel], [data-termpanel-toggle], .win-btns, .windows-menu, .termpanel, .toasts, .scrim, [role=dialog], [role=alertdialog]'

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
