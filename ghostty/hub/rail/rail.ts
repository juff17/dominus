#!/usr/bin/env node
// The rail: a few columns down the left of a Ghostty window, as the S3.1
// design draws it, switching the window between the workspace and the agent
// hub, with the agent counts and the New agent, help and settings buttons.
//   rail.ts <work|hub>     which of the two windows this rail sits in
// HUB_WIN is the Ghostty window number. The outer tmux passes clicks on the
// rail through without moving focus to it (layout.conf). Only Alt+← from the
// pane beside it gives it focus, and then ↑/↓ pick a button, ↵ presses it and
// Esc or Alt+→ hand focus back; it never keeps focus once you're done with it.

import { join } from 'node:path'
import { follow } from '../../agents/client.ts'
import { type Counts, counts } from '../../agents/model.ts'
import { logCrashes } from '../../core/crash.ts'
import { NEW_AGENT_KEY } from '../keys.ts'
import { type Mark, type Pressable, type RailActs, type RailButton, type RailView, frame, pressed, stepped } from './railview.ts'
import { load as settings } from '../../settings/settings.ts'
import { type Cell, RAIL_IDS, fit, gearFile, gearRow, sendGear } from '../../tui/gear.ts'
import { RAIL_REST, RAIL_TURNED } from '../../tui/gear-art.ts'
import { ACCENT, leave, out, paint, tokens } from '../../tui/term.ts'
import { logger } from '../../core/log.ts'
import { RUN, conf } from '../../core/paths.ts'
import { run } from '../../core/proc.ts'
import { CELL_ARGS, parseCell, tmuxOf } from '../../core/tmux.ts'
import { needTerminal, startPane } from '../../tui/screen.ts'

const log = logger('rail')
logCrashes(log)

const VIEW: RailView = process.argv[2] === 'hub' ? 'hub' : 'work'
const WIN = Number(process.env.HUB_WIN) || 0
const session = `layout-${WIN}`
let c: Pick<Counts, 'needs' | 'working' | 'done' | 'idle'> = { needs: 0, working: 0, done: 0, idle: 0 }

// Failures are logged (core/tmux.ts); the rail carries on as if they worked.
const { layout: tmux } = tmuxOf({ log })
const show = (view: RailView) => tmux('select-window', '-t', `${session}:${view}`)

// The hub's pane, to hand it the key that opens New agent (keys.ts).
async function newAgent() {
  await show('hub')
  const { out } = await tmux('list-panes', '-t', `${session}:hub`, '-F', '#{pane_id} #{@hub}')
  const pane = out.split('\n').find(l => l.endsWith(' 1'))?.split(' ')[0]
  if (pane) void tmux('send-keys', '-t', pane, '-l', NEW_AGENT_KEY)
  else log.warn('hub pane not found', { session })
}

// The keys overlay and the settings panel, on this window's client: a click
// doesn't say which client made it, but each outer session has one, its
// Ghostty window.
const BIN = conf('bin')
async function popup(cmd: string, ...args: string[]) {
  const { out } = await tmux('list-clients', '-t', session, '-F', '#{client_name}')
  const client = out.split('\n')[0]
  if (!client) return log.warn('no client for popup', { session, cmd })
  const argv = [join(BIN, cmd), client, ...args]
  const r = await run(argv)
  if (!r.ok) log.warn('popup failed', { cmd: argv, err: r.err })
}
const help = () => popup('ghostty-help', VIEW)

const openSettings = () => popup('ghostty-settings')

const cols = () => process.stdout.columns || 6
const rows = () => process.stdout.rows || 24
type Act = () => unknown
let buttons: Pressable<Act>[] = []

const acts: RailActs<Act> = {
  work: () => show('work'),
  hub: () => show('hub'),
  newAgent,
  help,
  settings: openSettings,
}

// ------------------------------------------------------------ keys

// Whether the rail's pane has focus, from tmux's focus reports, and the
// button the arrow keys rest on meanwhile: this window's own to begin with.
let focused = false
let cursor: RailButton = VIEW
const FOCUS_ON = '\x1b[?1004h'
const FOCUS_OFF = '\x1b[?1004l'
const FOCUS_IN = '\x1b[I'
const FOCUS_OUT = '\x1b[O'
const UP = new Set(['\x1b[A', '\x1bOA', 'k'])
const DOWN = new Set(['\x1b[B', '\x1bOB', 'j'])
const PRESS = new Set(['\r', ' '])
// Alt+→ reaches the rail from layout.conf, which passes it on here rather
// than move focus itself, so every way out goes through away().
const BACK = new Set(['\x1b', 'q', '\x1b[C', '\x1bOC', '\x1b[1;3C'])

// Focus back to the pane Alt+← came from, else the one to the rail's right.
async function away() {
  const pane = process.env.TMUX_PANE
  if (!pane) return
  if ((await tmux('last-pane', '-t', pane)).ok) return
  await tmux('select-pane', '-R', '-t', pane)
}

// Focus that leaves while the rail is still its window's active pane went
// with the window: another window shown, or Ghostty in the background. The
// rail hands it back, so the window comes back to the pane you were in.
async function focusLeft() {
  const pane = process.env.TMUX_PANE
  if (!pane) return
  const r = await tmux('display', '-p', '-t', pane, '#{pane_active}')
  if (r.ok && r.out.trim() === '1') await away()
}

async function press(b: Pressable<Act>, by: 'click' | 'key') {
  log.info('button pressed', { button: b.id, view: VIEW, by })
  if (focused) await away()
  await b.act()
}

function key(k: string) {
  if (k === FOCUS_IN || k === FOCUS_OUT) {
    focused = k === FOCUS_IN
    cursor = VIEW
    if (!focused) void focusLeft()
    return draw()
  }
  if (!focused) return
  if (UP.has(k) || DOWN.has(k)) {
    cursor = stepped(buttons, cursor, UP.has(k) ? -1 : 1) ?? cursor
    draw()
  } else if (PRESS.has(k)) {
    const b = buttons.find(b => b.id === cursor)
    if (b) void press(b, 'key')
  } else if (BACK.has(k)) void away()
}

// ------------------------------------------------------------ the gear

// The gear tops the rail (tui/gear.ts) and turns a few times as the window
// opens, then rests: turning while agents worked, it hardly ever stopped.
// Its PNGs are shared by every window's rails.
const GEARS = join(RUN, 'gear')
const FRAMES = [RAIL_REST, RAIL_TURNED] as const
const TURN_MS = 300
// Even, so it comes to rest the way it started.
const TURNS = 8
// Tall enough that the rail's width decides the gear's size.
const GEAR_MAX_ROWS = 8
// tmux knows the cell size once a client is attached: until then there's no
// gear, and a rail drawn before Ghostty attached would send it to nowhere.
let cell: Cell | null = null
// What was last sent to the terminal, so it's sent again only when the size
// or the theme colour changes.
let sent = ''
let turned = 0
// Sent ahead of the next frame.
let setup = ''

async function readCell() {
  const read = parseCell(await tmux(...CELL_ARGS))
  if (!read || (read.cw === cell?.cw && read.ch === cell?.ch)) return
  const opening = !cell
  cell = read
  draw()
  if (opening) spin()
}

function spin() {
  let left = TURNS
  const timer = setInterval(() => {
    left--
    turned = left % 2
    if (!left) clearInterval(timer)
    draw()
  }, TURN_MS)
}

function gear(): Mark | null {
  const f = cell && fit(RAIL_REST, cell, cols(), GEAR_MAX_ROWS)
  if (!cell || !f) return null
  const spec = `${f.scale} ${f.cols} ${f.rows} ${cell.cw} ${cell.ch} ${ACCENT}`
  if (spec !== sent) {
    sent = spec
    try {
      setup = FRAMES.map((art, i) => sendGear(RAIL_IDS[i], gearFile(GEARS, `rail-${i}`, art, f, cell as Cell), f)).join('')
      log.debug('gear sent', { scale: f.scale, cols: f.cols, rows: f.rows, cw: cell.cw, ch: cell.ch })
    } catch (err) {
      log.warn('gear not drawn', { dir: GEARS, err })
      return null
    }
  }
  return { cols: f.cols, rows: Array.from({ length: f.rows }, (_, r) => gearRow(RAIL_IDS[turned], f, r)) }
}

// ------------------------------------------------------------ main

function draw() {
  const f = frame(cols(), rows(), VIEW, c, acts, gear(), focused ? cursor : null)
  buttons = f.buttons
  paint(f.lines, { before: setup })
  setup = ''
}

needTerminal('rail.ts')
// tmux shares a resize out between the panes, the rail included, and the
// layout's window-resized hook only reaches the window being resized, so the
// rail puts its own width back. It checks on every update too, so a change in
// Settings shows within a second. On 'resize' rather than SIGWINCH, since a
// SIGWINCH handler can run before the new size is read.
const want = () => Number(process.env.GHOSTTY_RAIL_COLS) || settings()['layout.railCols']
function fitWidth() {
  if (cols() !== want() && process.env.TMUX_PANE) void tmux('resize-pane', '-t', process.env.TMUX_PANE, '-x', String(want()))
}
startPane({
  onData: data => {
    for (const t of tokens(data)) {
      if (t.mouse) {
        const b = pressed(buttons, t.mouse)
        if (b) void press(b, 'click')
      } else if (t.key) key(t.key)
    }
  },
  onResize: () => {
    fitWidth()
    draw()
  },
  quit: () => {
    out(FOCUS_OFF)
    leave()
    process.exit(0)
  },
  onEnter: FOCUS_ON,
})
follow(s => {
  c = counts(s.agents)
  fitWidth()
  draw()
})
draw()
void readCell()
// Picks up Ghostty attaching and a font size change.
setInterval(() => void readCell(), 3000)
