// Small parts every screen uses: icons, segmented choices, switches, the
// context ring, state glyphs and colours.

import type { ComponentChildren } from 'preact'
import { createPortal } from 'preact/compat'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { type Question, type Reply, type State, messageOf, say } from './api.ts'

export const ICON = {
  board: 'M3 4h5v16H3zM10 4h5v10h-5zM17 4h4v7h-4z',
  session: 'M3 5h18v14H3zM7 10l3 2.5L7 15M12 15h5',
  monitors: 'M3 12h4l2.5-6 5 12 2.5-6h4',
  approvals: 'M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6zM8.5 12l2.5 2.5 4.5-5',
  tickets: 'M3 6h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4zM15 6v12',
  todo: 'M10 6h10M10 12h10M10 18h10M4 6l1.2 1.2L7.5 5M4 12l1.2 1.2L7.5 11M4 18h3',
  diagrams: 'M3 4h7v5H3zM14 15h7v5h-7zM6.5 9v4h11v2',
  settings: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  folder: 'M3 6h7l2 2h9v11H3z',
  image: 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6',
}

export function Icon({ d, size = 18, width = 1.8, color = 'currentColor' }: { d: string; size?: number; width?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ flexShrink: 0, fill: 'none', stroke: color, strokeWidth: width, strokeLinecap: 'round', strokeLinejoin: 'round' }}>
      <path d={d} />
    </svg>
  )
}

export const STATE: Record<State | 'watching' | 'broke' | 'stopped', { glyph: string; color: string; wash: string; name: string }> = {
  needs: { glyph: '▲', color: 'var(--peach)', wash: 'rgba(255, 160, 77, 0.14)', name: 'Needs you' },
  working: { glyph: '✻', color: 'var(--blue)', wash: 'rgba(134, 175, 226, 0.14)', name: 'Working' },
  done: { glyph: '✓', color: 'var(--green)', wash: 'rgba(166, 227, 95, 0.14)', name: 'Done' },
  idle: { glyph: '○', color: 'var(--subtext0)', wash: 'var(--surface0)', name: 'Idle' },
  watching: { glyph: '◉', color: 'var(--rose)', wash: 'rgba(217, 139, 196, 0.14)', name: 'Watching' },
  broke: { glyph: '✗', color: 'var(--red)', wash: 'rgba(242, 100, 126, 0.14)', name: 'Broke' },
  stopped: { glyph: '■', color: 'var(--overlay1)', wash: 'var(--surface0)', name: 'Stopped' },
}

export function Seg<T extends string>({ label, value, options, onChange, names }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void; names?: Partial<Record<T, string>> }) {
  return (
    <div class="box" role="radiogroup" aria-label={label}>
      {options.map(o => (
        // biome-ignore lint/a11y/useSemanticElements: a segmented control: buttons with role radio, as WAI-ARIA describes, styled as one bar
        <button type="button" key={o} class="seg" role="radio" aria-checked={o === value} onClick={() => onChange(o)}>
          {names?.[o] ?? o}
        </button>
      ))}
    </div>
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

export function Ring({ pct, size = 16, stroke = 2.5, label }: { pct: number; size?: number; stroke?: number; label?: boolean }) {
  const r = (size - stroke) / 2 - 0.5
  const c = 2 * Math.PI * r
  const p = Math.max(0, Math.min(100, Math.round(pct)))
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Context ${p}% used`}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface0)" stroke-width={stroke} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--blue)" stroke-width={stroke} stroke-linecap="round" stroke-dasharray={`${(c * p) / 100} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      {label && (
        <text x={size / 2} y={size / 2 + 5} text-anchor="middle" fill="var(--text)" style={{ font: '700 14px var(--font-ui)' }}>
          {p}%
        </text>
      )}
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

export function Empty({ children }: { children: ComponentChildren }) {
  return <div class="empty">{children}</div>
}

// Highlights the first place `q` is in `text`, as the palette does.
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

// An image pasted into a box: the file dominusd saved, which the prompt
// names as [Image #n], and the pasted bytes as a blob: URL for its thumbnail.
export type Pasted = { n: number; path: string; url: string }

// Pasted images become files dominusd keeps. Each comes back with a blob:
// URL of its bytes, which the caller revokes (usePasted does).
export async function pastedImages(e: ClipboardEvent, forWhat: 'agent' | 'todo'): Promise<{ path: string; url: string }[]> {
  // Taken before the first await: once the paste event has run, a real
  // clipboard's items are emptied, and a type read then is '' (which
  // dominusd refuses as not an image).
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
    // The paste was taken from the box: one that didn't land says why.
    else say({ isOk: false, message: `The image wasn't added: ${messageOf(r as Reply).message}` })
  }
  return out
}

// A box's pasted images, numbered 1, 2… in the order they came. A number
// is never given twice, so a placeholder left in the text can't name a
// later image. Their blob: URLs go when an image is taken out, the list
// cleared, or the box unmounted.
export function usePasted(forWhat: 'agent' | 'todo') {
  const [images, setImages] = useState<Pasted[]>([])
  const last = useRef(0)
  const live = useRef(images)
  live.current = images
  useEffect(() => () => live.current.forEach(i => URL.revokeObjectURL(i.url)), [])
  // The images this paste added, or none.
  const paste = async (e: ClipboardEvent): Promise<Pasted[]> => {
    const got = await pastedImages(e, forWhat)
    // Numbered from a ref, not this render's list: a second paste whose
    // upload ends meanwhile would take the same number.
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

// Pasted images as thumbnails, as a chat app shows them in a message being
// written: a click opens one full size, × takes it out.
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

// One pasted image full size over everything, New agent's dialog too: put
// on the body, as a fixed box inside a transformed dialog would be placed
// and clipped by it.
function ImageView({ image, close }: { image: Pasted; close: () => void }) {
  return createPortal(
    <>
      <Scrim close={close} style={{ zIndex: '40' }} />
      <div role="dialog" aria-modal="true" aria-label={`Image #${image.n}`} class="dialog" style={{ top: '50%', transform: 'translate(-50%, -50%)', maxWidth: '92vw', maxHeight: '92vh', zIndex: 41 }}>
        <header>
          <h2 style={{ fontSize: 14, flex: 1 }}>
            Image #{image.n} <span class="sub mono" style={{ fontSize: 11.5, fontWeight: 400 }}>{image.path.split('/').pop()}</span>
          </h2>
          <button type="button" class="icon-btn" aria-label="Close" ref={autoFocus} onClick={close}>
            <Icon d={ICON.close} size={14} width={2.2} />
          </button>
        </header>
        <img src={image.url} alt={`Pasted #${image.n}`} style={{ display: 'block', minHeight: 0, maxWidth: '92vw', maxHeight: 'calc(92vh - 57px)', objectFit: 'contain', background: 'var(--crust)' }} />
      </div>
    </>,
    document.body,
  )
}

// The dimmed backdrop behind a dialog. A click on it, or Escape wherever the
// focus is, closes the dialog (the top one, when one is open over another).
// Tab and Shift+Tab go round the dialog's own controls: the page behind the
// scrim can't be clicked, so it can't take the keys either. A layout effect
// listens from the render on; a plain effect starts a frame later and misses
// an Escape pressed at once.
export function Scrim({ close, style }: { close: () => void; style?: Record<string, string> }) {
  const me = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // One dialog over another (an image opened from New agent): the keys
      // are the top one's, so Escape closes that one alone.
      const scrims = document.querySelectorAll('.scrim')
      if (scrims[scrims.length - 1] !== me.current) return
      if (e.key === 'Escape') close()
      if (e.key !== 'Tab') return
      const dialogs = document.querySelectorAll<HTMLElement>('[role=dialog], [role=alertdialog]')
      const dialog = dialogs[dialogs.length - 1]
      if (!dialog) return
      const stops = [...dialog.querySelectorAll<HTMLElement>('button, input, textarea, select, a[href], [tabindex]')].filter(el => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0)
      if (!stops.length) return
      const at = stops.indexOf(document.activeElement as HTMLElement)
      const to = e.shiftKey ? (at <= 0 ? stops.length - 1 : -1) : at === -1 || at === stops.length - 1 ? 0 : -1
      if (to === -1) return
      e.preventDefault()
      stops[to].focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])
  return <button type="button" class="scrim" ref={me} aria-label="Close" tabIndex={-1} style={style} onClick={close} />
}

// The question ask() puts: what it does, Cancel, and the answer that goes
// ahead, which has the keys so Enter says yes. One Settings can turn off
// has "Don't ask again" beside the buttons.
export function AskDialog({ q }: { q: Question }) {
  const [remember, setRemember] = useState(false)
  return (
    <>
      <Scrim close={() => q.answer(false)} />
      <div role="alertdialog" aria-modal="true" aria-label="Confirm" class="dialog" style={{ top: '28%', transform: 'translateX(-50%)', width: 'min(460px, 92vw)', padding: 20, gap: 18 }}>
        <p style={{ margin: 0, lineHeight: '21px' }}>{q.text}</p>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
          {q.skip && (
            <label class="sub" title={`Settings › ${q.skip === 'hub.askStopMonitor' ? 'Monitors' : 'Hub'} turns it back on`} style={{ display: 'flex', alignItems: 'center', gap: 7, marginRight: 'auto', fontSize: 12, cursor: 'pointer' }}>
              <input type="checkbox" checked={remember} onChange={e => setRemember((e.target as HTMLInputElement).checked)} style={{ margin: 0, accentColor: 'var(--patina)' }} />
              Don't ask again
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

// Escape closes a drawer as it closes a dialog, unless a dialog is open over
// it (that Escape is the dialog's) or the keys are in a terminal.
export function useEscape(close: () => void): void {
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.scrim') || (e.target as HTMLElement | null)?.closest('.xterm')) return
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])
}

// A ref that focuses its element once, when it mounts. The autofocus
// attribute only works on page load, not on a dialog opened later. Stable,
// so Preact calls it on mount and unmount only.
export function autoFocus(el: HTMLElement | null): void {
  el?.focus()
}
