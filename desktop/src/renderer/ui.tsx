// Small parts every screen uses: icons, segmented choices, switches, the
// context ring, state glyphs and colours.

import type { ComponentChildren } from 'preact'
import { useLayoutEffect } from 'preact/hooks'
import type { State } from './api.ts'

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

export function Switch({ label, on, onChange, children }: { label: string; on: boolean; onChange: (v: boolean) => void; children?: ComponentChildren }) {
  return (
    <button type="button" class="switch" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}>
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

// Pasted images become files dominusd keeps, named in the text as [Image #n].
export async function pastedImages(e: ClipboardEvent, forWhat: 'agent' | 'todo'): Promise<string[]> {
  const out: string[] = []
  for (const item of Array.from(e.clipboardData?.items ?? [])) {
    if (!item.type.startsWith('image/')) continue
    const f = item.getAsFile()
    if (!f) continue
    e.preventDefault()
    const bytes = new Uint8Array(await f.arrayBuffer())
    const r = await window.dominus.upload(`/v1/images?for=${forWhat}`, bytes, item.type)
    if (r.status === 201) out.push((r.body as { path: string }).path)
  }
  return out
}

// The dimmed backdrop behind a dialog. A click on it, or Escape wherever the
// focus is, closes the dialog. A layout effect listens from the render on;
// a plain effect starts a frame later and misses an Escape pressed at once.
export function Scrim({ close, style }: { close: () => void; style?: Record<string, string> }) {
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])
  return <button type="button" class="scrim" aria-label="Close" tabIndex={-1} style={style} onClick={close} />
}

// A ref that focuses its element once, when it mounts. The autofocus
// attribute only works on page load, not on a dialog opened later. Stable,
// so Preact calls it on mount and unmount only.
export function autoFocus(el: HTMLElement | null): void {
  el?.focus()
}
