// The rail's frame and its buttons, apart from the terminal, so where each
// button sits and what a click reaches can be tested (rail.test.ts).

import type { Lane } from '../../agents/board.ts'
import { t } from '../../core/text.ts'
import { type Mouse, leftPress } from '../../tui/input.ts'
import { type GearCells, centredRow } from '../../tui/gear.ts'
import { ACCENT, BOLD, P, type Span, bg, fg, render } from '../../tui/term.ts'

const BG = bg(P.crust)

export type RailView = 'work' | 'hub'
export type RailButton = 'work' | 'hub' | 'newAgent' | 'help' | 'settings'
// Any value, for tests.
export type RailActs<A> = Record<RailButton, A>
// Rows counted from 1.
export type Pressable<A> = { id: RailButton; y1: number; y2: number; act: A }
export type Mark = GearCells

// The rows the rail takes without the gear: a blank row, work, hub, the rule
// and the counts at the top, + new, ? help and ⚙ set at the bottom. The gear
// takes the blank row's place and has no row of its own under it: its cells'
// own margin is space enough.
const WITHOUT_MARK = 21

// `on` is the window the rail sits in; `cursor` the button the arrow keys
// rest on while the rail has focus, marked with a bar down its left edge.
function button(icon: string, label: string, on: boolean, cursor: boolean, w: number, dot = false) {
  const fill = cursor ? bg(P.surface1) : on ? bg(P.surface0) : BG
  const color = fg(cursor ? (on ? ACCENT : P.text) : on ? ACCENT : P.sub)
  const lead = (s: string): Span[] => (cursor ? [['▌', fg(ACCENT)], [s, color]] : [[` ${s}`, color]])
  const mark: Span[] = dot ? [[' ●', fg(P.peach)]] : []
  return [render([...lead(icon), ...mark], w, fill), render(lead(label), w, fill)]
}

// The gear at the top when there's room for it beside everything else, work
// and hub under it, the counts `tally` under them, and + new, ? help and
// ⚙ set kept to the bottom. `cursor` is the button the keys rest on, while
// the rail has focus. `isDown`: dominusd isn't answering, so the counts are
// as they last were, and dimmed.
export function frame<A>(w: number, h: number, view: RailView, tally: Record<Lane, number>, acts: RailActs<A>, mark: Mark | null = null, cursor: RailButton | null = null, isDown = false): { lines: string[]; buttons: Pressable<A>[] } {
  const gear = mark && h >= WITHOUT_MARK - 1 + mark.rows.length
  const lines = gear ? mark.rows.map(cells => centredRow(cells, mark.cols, w, BG)) : [render([], w, BG)]
  const buttons: Pressable<A>[] = []
  const add = (id: RailButton, ls: string[]) => {
    buttons.push({ id, y1: lines.length + 1, y2: lines.length + ls.length, act: acts[id] })
    lines.push(...ls, render([], w, BG))
  }
  add('work', button('▣', t('rail.work'), view === 'work', cursor === 'work', w))
  add('hub', button('◫', t('rail.hub'), view === 'hub', cursor === 'hub', w, tally.needs > 0))
  lines.push(render([[` ${'─'.repeat(Math.max(1, w - 2))}`, fg(P.surface1)]], w, BG))
  const count = (glyph: string, n: number, color: string, bold = false) => render([[` ${glyph} ${n}`, isDown ? fg(P.overlay0) : (bold ? BOLD : '') + fg(color)]], w, BG)
  lines.push(count('▲', tally.needs, tally.needs ? P.peach : P.overlay1, tally.needs > 0))
  lines.push(count('✻', tally.working, P.blue))
  lines.push(count('✓', tally.done, P.green))
  lines.push(count('○', tally.idle, P.sub))
  const tail = (id: RailButton, icon: string, label: string): [RailButton, string[]] => [id, button(icon, label, false, cursor === id, w)]
  const bottom = [tail('newAgent', '+', t('rail.new')), tail('help', '?', t('rail.help')), tail('settings', '⚙', t('rail.settings'))]
  // A rail too short for them all drops ⚙ set, then ? help, then + new,
  // rather than drawing them past its bottom edge.
  const height = () => bottom.reduce((n, [, ls]) => n + ls.length + 1, 0)
  while (bottom.length && lines.length + height() > h) bottom.pop()
  while (lines.length < h - height()) lines.push(render([], w, BG))
  for (const [id, ls] of bottom) add(id, ls)
  // Only buttons drawn whole can be clicked: on a very short rail the top
  // buttons can be cut off too.
  return { lines: lines.slice(0, h), buttons: buttons.filter(b => b.y2 <= h) }
}

// The button `by` steps (-1 up, 1 down) from `cursor`, among those drawn
// whole, stopping at the ends. A cursor on a button the rail no longer
// draws starts again from the top.
export function stepped(buttons: Pressable<unknown>[], cursor: RailButton, by: -1 | 1): RailButton | null {
  if (!buttons.length) return null
  const at = buttons.findIndex(b => b.id === cursor)
  if (at < 0) return buttons[0].id
  return buttons[Math.max(0, Math.min(buttons.length - 1, at + by))].id
}

// The column doesn't matter, the rail being one button wide.
export function pressed<A>(buttons: Pressable<A>[], mouse: Mouse): Pressable<A> | null {
  if (!leftPress(mouse)) return null
  return buttons.find(b => mouse.y >= b.y1 && mouse.y <= b.y2) ?? null
}
