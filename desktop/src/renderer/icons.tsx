import { type Tone, colorOf } from './states.ts'
import { Fragment, type ComponentChildren } from 'preact'
import { type Mark, isMark, splitMarks } from './marks.ts'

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
  clip: 'M19 11.5l-7.6 7.6a4.6 4.6 0 0 1-6.5-6.5l8-8a3 3 0 0 1 4.3 4.3l-8 8a1.5 1.5 0 0 1-2.1-2.1l7.2-7.2',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  spinner: 'M12 3a9 9 0 1 0 9 9',
  filter: 'M4 6.5h16M7.5 12h9M10.5 17.5h3',
  sidebar: 'M3.5 4.5h17v15h-17zM9 4.5v15',
  sidePanel: 'M3.5 4.5h17v15h-17zM15 4.5v15M7 9.5l2.5 2.5L7 14.5',
}

export const Icon = ({ d, size = 18, width = 1.8, tone, color = 'currentColor' }: { d: string; size?: number; width?: number; tone?: Tone; color?: string }) => (
  <svg class="icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" stroke={tone ? colorOf(tone) : color} stroke-width={d === ICON.more ? 4 : width}>
    <path d={d} />
  </svg>
)

export const Chevron = ({ up, isShut, size = 14 }: { up?: boolean; isShut?: boolean; size?: number }) => <Icon d={isShut ? ICON.right : up ? ICON.up : ICON.down} size={size} width={2} />

const RING = <circle cx="8" cy="8" r="5.8" />
const PLAY = <path d="M5.4 3.6v8.8L12.4 8z" fill="currentColor" />
const PEN = <path d="m3 13 .7-3L10.6 3.2l2.2 2.2L6 12.3z" />
const ART: Record<Mark, ComponentChildren> = {
  '▲': <path stroke="none" fill="currentColor" fill-rule="evenodd" d="M8 1.2a6.8 6.8 0 1 0 0 13.6A6.8 6.8 0 0 0 8 1.2zM7.1 4.8a.9.9 0 0 1 1.8 0v3.5a.9.9 0 0 1-1.8 0zM8 10.2a1 1 0 1 1 0 2 1 1 0 0 1 0-2z" />,
  '✻': (
    <>
      <circle cx="8" cy="8" r="5.8" opacity=".28" />
      <path d="M8 2.2A5.8 5.8 0 0 1 13.8 8" />
    </>
  ),
  '✓': <path d="m3.4 8.6 3 3 6.2-7" />,
  '○': <circle cx="8" cy="8" r="5.8" stroke-dasharray="2.2 2.35" />,
  '◌': <circle cx="8" cy="8" r="5.8" stroke-dasharray=".6 3.05" />,
  '◉': (
    <>
      {RING}
      <circle cx="8" cy="8" r="2.1" fill="currentColor" stroke="none" />
    </>
  ),
  '✗': (
    <>
      {RING}
      <path d="m6 6 4 4M10 6l-4 4" />
    </>
  ),
  '⊘': (
    <>
      {RING}
      <path d="m4 12 8-8" />
    </>
  ),
  '■': (
    <>
      {RING}
      <rect x="6" y="6" width="4" height="4" rx=".6" fill="currentColor" stroke="none" />
    </>
  ),
  '●': <circle cx="8" cy="8" r="3" fill="currentColor" stroke="none" />,
  '⏸': <path d="M5.6 4v8M10.4 4v8" stroke-width="2" />,
  '▶': PLAY,
  '↑': <path d="M8 13V3.4M4 7.2l4-4 4 4" />,
  '↓': <path d="M8 3v9.6M4 8.8l4 4 4-4" />,
  '↻': <path d="M13 7.4a5.2 5.2 0 1 0-1.4 4M13 3.4v4H9" />,
  '↩': <path d="M6.4 3.6 3 7l3.4 3.4M3.4 7h6a3.4 3.4 0 0 1 0 6.8H8" />,
  '⇢': <path d="M3 8h10M9 4l4 4-4 4" />,
  '✎': PEN,
  '✕': <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" />,
  '⚠': <path d="M8 2.6 14 13H2zM8 6.6v3M8 11.4v.1" />,
}

export const Glyph = ({ mark, size = 14, isLead }: { mark: Mark; size?: number; isLead?: boolean }) => (
  <svg class={`glyph${isLead ? ' lead' : ''}${mark === '✻' ? ' turns' : ''}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
    {ART[mark]}
  </svg>
)

export const Marked = ({ children }: { children: string }) => <>{splitMarks(children).map((s, i) => (isMark(s) ? <Glyph key={i} mark={s} isLead /> : <Fragment key={i}>{s}</Fragment>))}</>
