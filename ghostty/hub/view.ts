// The hub's frames, apart from the terminal: the board and the list it shows
// beside an open session. Each returns its lines, its clickable regions, and
// the selection and scroll as drawing left them. Nothing here reads the
// clock, the settings or the terminal, so a frame can be tested from a fixed
// state (view.test.ts).

import type { Asked } from './actions.ts'
import {
  type Focus,
  LANE_GAP,
  type ListItem,
  type Monitored,
  type Pickable,
  type Selected,
  boardRows,
  filledOf,
  keptFocus,
  laneFocus,
  laneColumns,
  listItems,
  listScroll,
  listSelection,
  pickable,
  selector,
  trayWindow,
  where,
} from './board.ts'
import type { Peek } from './peek.ts'
import { type GearCells, centredRow } from '../tui/gear.ts'
import type { Agent, Monitor } from '../agents/classify.ts'
import { type Counts, type Lane, type Lanes, cardHeights, counts, lanes, monitorsOf, scrollTo, watches } from '../agents/board.ts'
import { ownBranch } from '../agents/place.ts'
import { pipelineResult } from '../agents/transcript.ts'
import { lookup, t } from '../core/text.ts'
import { type Hint, hintSpans } from '../tui/chrome.ts'
import { type BoxLine, button as buttonSpans, card, confirm as question, field, laneHeader, pressAgain } from '../tui/controls.ts'
import type { Look } from '../tui/palette.ts'
import { ACCENT, BOLD, ITALIC, type Line, MONITOR, P, STATE, STOPPED, type Span, ago, bg, clean, fg, render, spanWidth, split, width, wrap } from '../tui/term.ts'

// A clickable region of a frame, its cells counted from 1; `wheel` is the
// lane (4: the monitors strip) the wheel scrolls over it.
export type Hit = { x1: number; x2: number; y1: number; y2: number; act: () => unknown; wheel?: Focus }
export type Scroll = Record<Lane | 'list', number>
export type Note = { text: string; color: string; until: number }

// `agents` is filtered already.
export type HubUi = {
  agents: Agent[]
  filter: string
  filtering: boolean
  filterAt: number | undefined
  focus: Focus
  selected: Selected
  scroll: Scroll
  listSel: string | null
  peek: Peek | null
  confirm: Asked | null
  note: Note | null
  win: number
  now: number
  // The gear the board shows when nothing's running (hub.ts); null until it
  // can be drawn.
  splash?: GearCells | null
  // No snapshot from dominusd yet: an empty board says nothing about what runs.
  waiting?: boolean
}
// From Settings. `broke` and `attention` are the monitor event tags that mean
// broke and need you.
export type HubPrefs = { shown: readonly Lane[]; doneCards: number; monitorRows: number; broke: Set<string>; attention: Set<string> }
export type ClickActs = {
  newAgent: () => unknown
  pick: (lane: Focus, id: string) => void
  pickMonitor: (key: string) => void
  closePeek: () => unknown
  openItem: (it: Pickable) => unknown
}
export type Size = { w: number; h: number }
export type HubFrame = { lines: string[]; hits: Hit[]; focus: Focus; selected: Selected; scroll: Scroll; listSel: string | null }

const LANE_BG = bg(P.mantle)
const CARD_BG = bg(P.base)
const SEL_BG = bg(P.surface0)
const nothing = (name: Lane | 'monitors') => t(`hub.empty.${name}`)
const MONITORS_LOOK: Look = { glyph: '◉', color: P.rose, name: t('hub.monitors') }

const kilo = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))
// Why a monitor ended: the hub's own reasons have words in agents.ended;
// any other is the line Claude Code gave, shown as it is.
const endedWhy = (reason: string) => {
  const words = lookup(`agents.ended.${reason}`)
  return typeof words === 'string' ? words : reason
}
// A worktree is marked, and named only by a branch of its own (ownBranch):
// its folder is a slug of the task, which the title says better.
export function placeOf(a: Agent): string {
  if (!a.worktree) return a.branch ? ` ⎇ ${a.branch}` : ''
  const branch = ownBranch(a)
  return branch ? ` ⑂ ${branch}` : ' ⑂'
}

// Key and label pairs; no-break spaces inside a pair, so a wrapped footer
// breaks only between pairs.
export const hint = (pairs: readonly Hint[]): Span[] => hintSpans(pairs, { noBreak: true })

// `cells` is its width with the space after, for its click area.
function newButton(label: string) {
  const spans: Span[] = [...buttonSpans(`+ ${label}`, { key: 'alt+n', main: true, round: true }), [' ', '']]
  return { spans, cells: spanWidth(spans) }
}

const header = laneHeader

function empty(text: string, w: number) {
  const pad = Math.max(0, Math.floor((w - width(text)) / 2))
  return render([[`${' '.repeat(pad)}${text}`, ITALIC + fg(P.overlay1)]], w, LANE_BG)
}

export type CardCtx = { win: number; now: number; broke: Set<string> }

const CMD_COLOR: Record<Lane, string> = { needs: P.peach, working: P.blue, done: P.text, idle: P.sub }

// A card a monitor raised whose last event broke reads red, as the tray
// has it.
function cmdColor(name: Lane, a: Agent, broke: Set<string>) {
  if (name === 'needs' && a.need === 'monitor' && broke.has(a.cmd.match(/^\[([\w-]+)/)?.[1] ?? '')) return P.red
  return CMD_COLOR[name]
}

// The right of a full card's second line: in Needs you what answers it, in
// the other lanes its context size.
function cardNote(name: Lane, a: Agent, raised: Monitor | null): Span[] {
  if (name !== 'needs') return a.ctx ? [[t('hub.card.ctx', { n: kilo(a.ctx) }), fg(P.overlay1)]] : []
  if (a.need === 'monitor') return [[`◉ ${raised ? clean(raised.kind) : t('hub.card.monitor')}`, fg(P.rose)]]
  // A background session's prompt is answered in the session: a and d need
  // a pane to send the keys to (services/agents.ts answer).
  if (a.need === 'permission' && a.pane)
    return hint([
      ['a', t('hub.keys.allow')],
      ['d', t('hub.keys.deny')],
      ['↵', t('hints.open')],
    ])
  return hint([['↵', a.need === 'question' ? t('hub.keys.answer') : t('hints.open')]])
}

function lineCard(name: Lane, a: Agent, label: string, age: string, w: number, on: boolean, win: number) {
  const done = name === 'done'
  const mark: Span[] = done ? [['✓ ', fg(P.green)]] : a.stopped ? [[`${STOPPED.glyph} `, fg(STOPPED.color)]] : []
  const left: Span[] = [
    [on ? ' ▌' : '  ', fg(ACCENT)],
    ...mark,
    [clean(a.repo), fg(P.sub)],
    [` ${label}`, done ? fg(P.text) : a.stopped ? fg(P.sub) : BOLD + fg(P.text)],
  ]
  return split(left, [[done ? `  ${age} ` : `  ${where(a, win)} · ${age} `, fg(P.sub)]], w, on ? SEL_BG : LANE_BG)
}

export function agentCard(name: Lane, a: Agent, hgt: number, w: number, on: boolean, ctx: CardCtx): string[] {
  const { now } = ctx
  // A card a monitor raised is named after what it watches.
  const raised = a.need === 'monitor' ? (a.monitors.find(m => m.state === 'action') ?? null) : null
  const label = clean(raised ? raised.description : a.title)
  const age = ago(name === 'working' ? a.stateSince : a.since, now)
  if (hgt === 1) return [lineCard(name, a, label, age, w, on, ctx.win)]
  const title: Span[] = [
    [` ${clean(a.repo)}`, BOLD + fg(on ? ACCENT : P.text)],
    [`${clean(placeOf(a))} `, fg(P.sub)],
  ]
  const right: Span[] = [[` ${where(a, ctx.win)} · ${age} `, fg(P.sub)]]
  const toolAge = name === 'working' && a.cmd !== t('agents.cmd.thinking') ? ` ${ago(a.since, now)}` : ''
  const doing: Span[] = [
    [clean(a.cmd), fg(cmdColor(name, a, ctx.broke))],
    [toolAge, fg(P.sub)],
  ]
  const named: Span = [label, BOLD + fg(P.text)]
  const lines: BoxLine[] =
    hgt >= 4 ? [[named], { left: doing, right: [['  ', ''], ...cardNote(name, a, raised)] }] : [[named, [' · ', fg(P.overlay1)], ...doing]]
  const border = on ? ACCENT : a.need === 'monitor' ? P.rose : P.surface1
  return card(title, right, lines, w, { border, fill: on ? SEL_BG : CARD_BG })
}

// The footer's rows: one, or up to FOOTER_ROWS when its question, note or
// keys need more to be read whole, as they do in the list beside a session.
const FOOTER_ROWS = 4
const wrapped = (spans: Line, w: number) => wrap(spans, w - 1, FOOTER_ROWS).map(l => render([[' '], ...l], w))

// A question's words and answers, as the footer draws them.
function questionSpans(confirm: Pick<Asked, 'text' | 'skip' | 'key'>): Span[] {
  const skip: Hint[] = confirm.skip ? [['a', t('hub.dontAskAgain')]] : []
  // An agent's title in it is the agent's text: no tab or terminal code of
  // its own reaches the pane (term.ts clean).
  const [ask, ...answers] = question(clean(confirm.text), [...pressAgain(confirm.key), ...skip])
  // The gap before an answer stays a break; a key of two words (other keys) holds together.
  const hold = (s: string): string => s.replaceAll(' ', ' ')
  const held = answers.map(([s, style]): Span => [s.startsWith('  ') ? `  ${hold(s.slice(2))}` : hold(s), style])
  return [ask, ...held]
}

// Whether a question shows whole in a footer `w` wide: in its rows, with no
// word wider than a row (one is cut, not broken).
export function fitsFooter(confirm: Pick<Asked, 'text' | 'skip' | 'key'>, w: number): boolean {
  const rows = wrap(questionSpans(confirm), w - 1)
  return rows.length <= FOOTER_ROWS && rows.every(r => spanWidth(r) <= w - 1)
}

export function footer(
  { confirm, note, now }: { confirm: Pick<Asked, 'text' | 'skip' | 'key'> | null; note: Note | null; now: number },
  keys: readonly Hint[],
  w: number,
): string[] {
  // A question comes first: it's what the next key answers. Each answer's
  // key and word are held together with no-break spaces, so a wrapped
  // question breaks only between answers.
  if (confirm) return wrapped(questionSpans(confirm), w)
  if (note && note.until > now) return wrapped([[clean(note.text), fg(note.color)]], w)
  return keys.length ? wrapped(hint(keys), w) : []
}

// ------------------------------------------------------------ the board

// What a board frame's parts share, move and add to while it's drawn.
type Board = {
  ui: HubUi
  prefs: HubPrefs
  acts: ClickActs
  l: Lanes<Agent>
  strip: Monitored[]
  focus: Focus
  sel: ReturnType<typeof selector>
  scroll: Scroll
  hits: Hit[]
  ctx: CardCtx
}

// The filter while there is one, for a frame's top line: the board's and the
// list's both narrow to it, so each says so.
function filterSpans(ui: HubUi): Span[] {
  if (!ui.filtering && !ui.filter) return []
  // A cell more than the text, for the caret at its end, kept while the
  // caret is inside it, so the header doesn't shift as it moves.
  const fw = width(clean(ui.filter)) + 1
  const typed = field({ text: ui.filter, at: ui.filterAt, w: fw, focused: ui.filtering })
  return [['/', fg(ACCENT)], ...typed, [' '.repeat(fw - spanWidth(typed) + 2), '']]
}

function summary(board: Pick<Board, 'ui' | 'hits' | 'acts'>, tally: Counts, W: number) {
  const { ui } = board
  const tasks = t('hub.summary.tasks', { n: tally.needs + tally.working + tally.done + tally.idle })
  const left: Span[] = [
    [` ${tasks} · ${t('hub.summary.monitors', { n: tally.monitors })}   `, BOLD + fg(P.text)],
    [`▲ ${t('hub.summary.needs', { n: tally.needs })}`, BOLD + fg(P.peach)],
    [`  ✻ ${t('hub.summary.working', { n: tally.working })}`, fg(P.blue)],
    [`  ✓ ${t('hub.summary.done', { n: tally.done })}`, fg(P.green)],
    [`  ○ ${t('hub.summary.idle', { n: tally.idle })}`, fg(P.sub)],
    [`  ◉ ${t('hub.summary.watching', { n: tally.watching })}`, fg(P.rose)],
  ]
  const right = filterSpans(ui)
  const button = newButton(t('hub.newAgent'))
  right.push(...button.spans)
  board.hits.push({ x1: W - button.cells + 1, x2: W, y1: 1, y2: 1, act: board.acts.newAgent })
  return split(left, right, W)
}

function lane(board: Board, name: Lane, w: number, h: number, laneIndex: Focus, x: number) {
  const items = board.l[name]
  const { i: sel } = board.sel.lane(name)
  const out = [header(STATE[name], items.length, w), render([], w, LANE_BG)]
  const room = h - 2
  const heights = cardHeights(name, items.length, room, board.prefs.doneCards)
  const top = scrollTo(heights, room, board.focus === laneIndex ? sel : -1, board.scroll[name])
  board.scroll[name] = top
  if (top > 0) out.push(render([[` ▴ ${t('hub.above', { n: top })}`, fg(P.sub)]], w, LANE_BG))
  if (!items.length) out.push(render([], w, LANE_BG), empty(nothing(name), w))
  let i = top
  for (; i < items.length; i++) {
    const hgt = heights[i]
    const reserve = i < items.length - 1 ? 1 : 0
    if (out.length + hgt + reserve > h) break
    const y = out.length + 3
    const { id } = items[i]
    board.hits.push({ x1: x, x2: x + w - 1, y1: y, y2: y + hgt - 1, act: () => board.acts.pick(laneIndex, id), wheel: laneIndex })
    out.push(...agentCard(name, items[i], hgt, w, board.focus === laneIndex && i === sel, board.ctx))
  }
  const more = items.length - i
  while (out.length < h - (more > 0 ? 1 : 0)) out.push(render([], w, LANE_BG))
  // A card that ends on the lane's last row gives that row up to the cue, so
  // hidden cards are never hidden silently.
  if (more > 0) {
    out.length = Math.min(out.length, h - 1)
    out.push(render([[` ▾ ${t('hub.more', { n: more })}`, BOLD + fg(name === 'needs' ? P.peach : P.sub)]], w, LANE_BG))
  }
  return out.slice(0, h)
}

// Red for broke, peach for needing you, as the tray and the lanes have them.
// A [pipeline] line is coloured by how it ended.
function tagColor({ tag, line }: { tag: string; line: string }, prefs: HubPrefs) {
  const result = tag === 'pipeline' ? pipelineResult(line) : ''
  if (result === 'failed') return P.red
  if (result === 'canceled' || result === 'skipped') return P.sub
  if (prefs.broke.has(tag)) return P.red
  if (prefs.attention.has(tag)) return P.peach
  return /comment|review/.test(tag) ? P.mauve : P.rose
}

// Column widths of a monitor's row before its last event, which takes the
// rest, on a board wide enough for them all and an event of MIN_EVENT_COLS.
const STATE_COLS = 18
const TARGET_COLS = 34
const OWNER_COLS = 24
const MIN_EVENT_COLS = 16

// A narrower board (Settings' hub.boardCols goes down to 60) shrinks the
// three columns alike, so a row is always exactly w wide and never wraps.
function monitorColumns(w: number): { state: number; target: number; owner: number; event: number } {
  const fixed = STATE_COLS + TARGET_COLS + OWNER_COLS
  const k = Math.min(1, Math.max(0, w - MIN_EVENT_COLS) / fixed)
  const state = Math.floor(STATE_COLS * k)
  const target = Math.floor(TARGET_COLS * k)
  const owner = Math.floor(OWNER_COLS * k)
  return { state, target, owner, event: Math.max(0, w - state - target - owner) }
}

function monitorRow(m: Monitored, on: boolean, w: number, ui: HubUi, prefs: HubPrefs) {
  const cols = monitorColumns(w)
  const fill = on ? SEL_BG : LANE_BG
  const look = MONITOR[m.state]
  const ev = m.event
  const stateCol = render(
    [
      [on ? ' ▌' : '  ', fg(ACCENT)],
      [`${look.glyph} ${look.name}`, BOLD + fg(look.color)],
    ],
    cols.state,
    fill,
  )
  const target = render([[clean(m.description), BOLD + fg(P.text)]], cols.target, fill)
  const owner = render([[` ${clean(m.agent.repo)} · ${clean(m.kind)}`, fg(P.sub)]], cols.owner, fill)
  const when = m.ended ? clean(endedWhy(m.ended.reason)) : ago(ev ? ev.at : m.startedAt, ui.now)
  const busy: Span[] = m.busy ? [['✻ ', fg(P.blue)]] : []
  const last: Span = ev ? [clean(ev.line), fg(tagColor(ev, prefs))] : [t('hub.firstEvent'), fg(P.overlay1)]
  const event = split([...busy, last], [[` ${when} `, fg(m.state === 'stale' ? P.peach : P.sub)]], cols.event, fill)
  return stateCol + target + owner + event
}

// `y0` is its first row on screen.
function monitorRows(board: Board, w: number, h: number, y0: number) {
  const { strip } = board
  const { i: sel } = board.sel.monitor()
  const out = [header(MONITORS_LOOK, strip.length, w, [[`   ${t('hub.monitorsNote')}`, fg(P.sub)]]), render([], w, LANE_BG)]
  if (!strip.length) out.push(empty(`${nothing('monitors')} · n → ${t('hub.empty.monitorsStart')}`, w))
  // Like the lanes, a full tray says how many it hides.
  const { top, room } = trayWindow(strip.length, h - out.length, sel)
  strip.slice(top, top + room).forEach((m, k) => {
    const { key } = m
    board.hits.push({ x1: 1, x2: w, y1: y0 + out.length, y2: y0 + out.length, act: () => board.acts.pickMonitor(key), wheel: 4 })
    out.push(monitorRow(m, board.focus === 4 && top + k === sel, w, board.ui, board.prefs))
  })
  // The wheel anywhere over a strip with monitors scrolls the strip, not
  // the lane that had focus; a click there off a row does nothing. Pushed
  // after the rows, so a click on one still picks it.
  if (strip.length) board.hits.push({ x1: 1, x2: w, y1: y0, y2: y0 + h - 1, act: () => undefined, wheel: 4 })
  const hidden = strip.length - top - room
  if (top > 0 || hidden > 0) {
    const above = top > 0 ? `▴ ${t('hub.above', { n: top })}  ` : ''
    const below = hidden > 0 ? `▾ ${t('hub.more', { n: hidden })}` : ''
    out.push(render([[`  ${above}${below}  ${t('hub.trayKeys', { tab: 'tab', move: 'j/k' })}`, BOLD + fg(P.sub)]], w, LANE_BG))
  }
  while (out.length < h) out.push(render([], w, LANE_BG))
  return out.slice(0, h)
}

// r and R show only while there's a stopped agent to restart.
const restartKeys = (agents: readonly Agent[]): Hint[] => (agents.some(a => a.stopped && !watches(a)) ? [['r/R', t('hub.keys.restart')]] : [])

const boardKeys = (focus: Focus, agents: readonly Agent[]): Hint[] => [
  ['h/l', t('hub.keys.lane')],
  ['j/k', t('hub.keys.agent')],
  ['tab', t('hub.keys.monitors')],
  ['↵', t('hints.open')],
  ['a/d', t('hub.keys.allowDeny')],
  ['e', t('hub.keys.reviewed')],
  ['o', t('hub.keys.goToTab')],
  ['x', focus === 4 ? t('hub.keys.stopMonitor') : t('hints.close')],
  ...restartKeys(agents),
  ['alt+d', t('hub.keys.diagrams')],
  ['alt+e', t('hub.keys.editor')],
  ['n', t('hub.keys.new')],
  ['/', t('hints.filter')],
]

// ------------------------------------------------------------ nothing running

// No card in any lane the board shows and no monitor, with no filter hiding
// any: the board shows the gear. An agent can be running with nowhere to go
// (Idle turned off, or a watcher whose monitor hasn't started), and the
// board's empty lanes would say less than the gear.
export function quiet(ui: Pick<HubUi, 'agents' | 'filter'>, shown: readonly Lane[]): boolean {
  if (ui.filter) return false
  const l = lanes(ui.agents)
  return shown.every(name => l[name].length === 0) && monitorsOf(ui.agents).length === 0
}

// The whole screen in place of the summary, the lanes and the monitors: the
// gear (left out until hub.ts can draw it, or when it won't fit), the name,
// and a way to start an agent or go back. No key bar: the footer shows only
// a question or a note.
function splashFrame(ui: HubUi, { w: W, h: H }: Size, acts: ClickActs): HubFrame {
  const hits: Hit[] = []
  const foot = footer(ui, [], W)
  const panel = Math.max(0, H - foot.length)
  const blank = render([], W, LANE_BG)
  const centred = (spans: Span[]) => render([[' '.repeat(Math.max(0, Math.floor((W - spanWidth(spans)) / 2)))], ...spans], W, LANE_BG)
  const button = newButton(t('hub.newAgent'))
  const choice: Span[] = [...button.spans, [`  ${t('hub.splash.or')}   `, fg(P.sub)], ['ctrl+shift+w', BOLD + fg(P.text)], [` ${t('hub.splash.back')}`, fg(P.sub)]]
  const words = [
    centred([[[...t('hub.splash.name')].join(' '), BOLD + fg(P.text)]]),
    blank,
    centred([[t(ui.waiting ? 'hub.splash.waiting' : 'hub.splash.quiet'), ITALIC + fg(P.sub)]]),
    blank,
    centred(choice),
  ]
  const gear = ui.splash && ui.splash.rows.length + 1 + words.length <= panel ? ui.splash : null
  const block = gear ? [...gear.rows.map(cells => centredRow(cells, gear.cols, W, LANE_BG)), blank, ...words] : words
  const top = Math.max(0, Math.floor((panel - block.length) / 2))
  const body = Array.from({ length: panel }, (_, r) => block[r - top] ?? blank)
  // The choice is the block's last row; rows count from 1.
  const x1 = Math.max(0, Math.floor((W - spanWidth(choice)) / 2)) + 1
  if (top + block.length <= panel) hits.push({ x1, x2: x1 + button.cells - 1, y1: top + block.length, y2: top + block.length, act: acts.newAgent })
  return { lines: [...body, ...foot].slice(0, H), hits, focus: ui.focus, selected: { ...ui.selected }, scroll: { ...ui.scroll }, listSel: ui.listSel }
}

// ------------------------------------------------------------ the board

export function boardFrame(ui: HubUi, prefs: HubPrefs, size: Size, acts: ClickActs): HubFrame {
  if (quiet(ui, prefs.shown)) return splashFrame(ui, size, acts)
  const { w: W, h: H } = size
  const l = lanes(ui.agents)
  const strip = monitorsOf(ui.agents)
  const selected = { ...ui.selected }
  const board: Board = {
    ui,
    prefs,
    acts,
    l,
    strip,
    // When the focused lane is empty (at start, or its last card moved on),
    // focus goes to the next lane that has cards.
    focus: keptFocus(ui.focus, filledOf(l, strip, prefs.shown)),
    sel: selector(selected, l, strip),
    scroll: { ...ui.scroll },
    hits: [],
    ctx: { win: ui.win, now: ui.now, broke: prefs.broke },
  }
  const lines = [summary(board, counts(ui.agents), W), render([], W)]
  // The key line wraps on a board narrower than it: the lanes and the tray
  // give up the rows it takes past one, so the tray's last row (and the
  // monitor under the cursor) is never under it.
  const foot = footer(ui, boardKeys(board.focus, ui.agents), W)
  const { stripH, laneH } = boardRows(H - (foot.length - 1), strip.length, prefs.monitorRows)
  const at = laneColumns(W, prefs.shown.length)
  const cols = prefs.shown.map((name, i) => lane(board, name, at[i].w, laneH, laneFocus(i), at[i].x))
  for (let r = 0; r < laneH; r++) lines.push(cols.map(c => c[r]).join(' '.repeat(LANE_GAP)))
  lines.push(render([], W))
  lines.push(...monitorRows(board, W, stripH, lines.length + 1))
  return { lines: [...lines.slice(0, H - foot.length), ...foot], hits: board.hits, focus: board.focus, selected, scroll: board.scroll, listSel: ui.listSel }
}

// ------------------------------------------------------------ the list

function listRows(it: ListItem, W: number, ui: HubUi, listSel: string | null): string[] {
  if ('spacer' in it) return [render([], W)]
  if ('group' in it) return [header(it.group === 'monitors' ? MONITORS_LOOK : STATE[it.group], it.count, W)]
  if ('empty' in it) return [render([[`   ${nothing(it.empty)}`, ITALIC + fg(P.overlay1)]], W)]
  const fill = it.id === listSel ? SEL_BG : ''
  if (it.monitor) {
    const look = MONITOR[it.monitor.state]
    const head: Span[] = [
      [` ${look.glyph} `, fg(look.color)],
      [clean(it.monitor.description), BOLD + fg(P.text)],
    ]
    return [split(head, [[` ${ago(it.monitor.event?.at ?? it.monitor.startedAt, ui.now)} `, fg(P.sub)]], W, fill)]
  }
  const a = it.agent
  const open = ui.peek && a.id === ui.peek.id
  return [
    split(
      [
        open ? [' ▶ ', fg(ACCENT)] : a.stopped ? [` ${STOPPED.glyph} `, fg(STOPPED.color)] : ['   ', ''],
        [clean(a.title), BOLD + fg(a.stopped ? P.sub : P.text)],
      ],
      [[` ${ago(a.since, ui.now)} `, fg(P.sub)]],
      W,
      fill,
    ),
    render([['   '], [clean(a.repo), fg(P.sub)], [clean(placeOf(a)), fg(P.overlay1)], [` · ${clean(a.cmd)}`, fg(P.overlay1)]], W, fill),
  ]
}

// The board as one column (board.ts listItems), beside an open session or
// on a screen too narrow for lanes.
export function listFrame(ui: HubUi, prefs: HubPrefs, { w: W, h: H }: Size, acts: ClickActs): HubFrame {
  const hits: Hit[] = []
  const scroll = { ...ui.scroll }
  const { peek } = ui
  const button = newButton(t('hub.new'))
  const back: Span[] = [[' ', ''], ...buttonSpans(`◂ ${t('hub.board')}`, { key: 'ctrl+shift+b', color: P.text, round: true })]
  const title: Span[] = [[` ${t('hub.title')}`, BOLD + fg(ACCENT)]]
  const right: Span[] = [...filterSpans(ui), ...button.spans]
  const lines = [split(peek ? back : title, right, W), render([], W)]
  hits.push({ x1: W - button.cells + 1, x2: W, y1: 1, y2: 1, act: acts.newAgent })
  // Only as wide as the button is drawn: a long filter cuts it (split cuts
  // the left first), and a click on the filter mustn't close the session.
  const backCells = Math.min(spanWidth(back), W - spanWidth(right))
  if (peek && backCells > 0) hits.push({ x1: 1, x2: backCells, y1: 1, y2: 1, act: acts.closePeek })
  const items = listItems(lanes(ui.agents), monitorsOf(ui.agents), prefs.shown, peek?.id)
  const listSel = listSelection(items, ui.listSel, peek?.id)
  const drawn = items.map(it => listRows(it, W, ui, listSel))
  const monitor = pickable(items).find(x => x.id === listSel)?.monitor ?? null
  const listKeys: Hint[] = [
    ['↵', t('hints.open')],
    peek ? ['alt+→', t('hub.keys.session')] : ['esc', t('hub.keys.workspace')],
    ['ctrl+x', monitor ? t('hub.keys.stopMonitor') : t('hints.close')],
    ...restartKeys(ui.agents),
  ]
  const foot = footer(ui, listKeys, W)
  const room = H - 2 - foot.length
  const sel = items.findIndex(x => x.id === listSel)
  // Scrolling counts rows, not items.
  scroll.list = listScroll(
    items,
    drawn.map(r => r.length),
    sel,
    scroll.list,
    room,
  )
  let row = 0
  items.forEach((it, i) => {
    for (const line of drawn[i]) {
      if (row >= scroll.list && row < scroll.list + room) {
        const y = lines.length + 1
        if (it.id !== undefined) hits.push({ x1: 1, x2: W, y1: y, y2: y, act: () => acts.openItem(it) })
        lines.push(line)
      }
      row++
    }
  })
  while (lines.length < H - foot.length) lines.push(render([], W))
  return { lines: [...lines, ...foot].slice(0, H), hits, focus: ui.focus, selected: { ...ui.selected }, scroll, listSel }
}
