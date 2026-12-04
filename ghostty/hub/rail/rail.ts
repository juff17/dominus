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
import { follow } from '../../services/feed.ts'
import { type Counts, counts } from '../../agents/board.ts'
import { logCrashes } from '../../core/crash.ts'
import { type Mark, type Pressable, type RailActs, type RailButton, type RailView, frame, pressed, stepped } from './railview.ts'
import { load as settings } from '../../settings/settings.ts'
import { RAIL_IDS, gearCells, gearSender } from '../../tui/gear.ts'
import { RAIL_REST, RAIL_TURNED } from '../../tui/gear-art.ts'
import { FOCUS_IN, FOCUS_OFF, FOCUS_ON, FOCUS_OUT } from '../../tui/input.ts'
import { leave, out, paint, tokens } from '../../tui/term.ts'
import { logger } from '../../core/log.ts'
import { onNewBuild } from '../../core/build.ts'
import { RUN, conf } from '../../core/paths.ts'
import { run } from '../../core/proc.ts'
import { CELL_ARGS, parseCell, tmuxOf } from '../../core/tmux.ts'
import { needTerminal, startPane } from '../../tui/screen.ts'
import { NEW_AGENT_KEY } from '../../core/keys.ts'

const log = logger('rail')
logCrashes(log)

const VIEW: RailView = process.argv[2] === 'hub' ? 'hub' : 'work'
const WIN = Number(process.env.HUB_WIN) || 0
const session = `layout-${WIN}`
let tally: Pick<Counts, 'needs' | 'working' | 'done' | 'idle'> = { needs: 0, working: 0, done: 0, idle: 0 }
let isDown = false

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
const TURN_MS = 300
// Even, so it comes to rest the way it started.
const TURNS = 8
// Tall enough that the rail's width decides the gear's size.
const GEAR_MAX_ROWS = 8
// tmux knows the cell size once a client is attached: until then there's no
// gear, and a rail drawn before Ghostty attached would send it to nowhere.
const gears = gearSender({
  dir: join(RUN, 'gear'),
  frames: [
    { id: RAIL_IDS[0], name: 'rail-0', art: RAIL_REST },
    { id: RAIL_IDS[1], name: 'rail-1', art: RAIL_TURNED },
  ],
  log,
})
let turned: 0 | 1 = 0

async function readCell() {
  const opening = !gears.cell
  if (!gears.readCell(parseCell(await tmux(...CELL_ARGS)))) return
  draw()
  if (opening) spin()
}

function spin() {
  let left = TURNS
  const timer = setInterval(() => {
    left--
    turned = left % 2 ? 1 : 0
    if (!left) clearInterval(timer)
    draw()
  }, TURN_MS)
}

function gear(): Mark | null {
  const f = gears.fit(cols(), GEAR_MAX_ROWS)
  return f && gearCells(RAIL_IDS[turned], f)
}

// ------------------------------------------------------------ main

function draw() {
  const f = frame(cols(), rows(), VIEW, tally, acts, gear(), focused ? cursor : null, isDown)
  buttons = f.buttons
  paint(f.lines, { before: gears.takeSetup() })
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
const quit = (): void => {
  out(FOCUS_OFF)
  leave()
  process.exit(0)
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
  quit,
  onEnter: FOCUS_ON,
})
// A new commit (a pull, a merge): the rail starts again on its code, as
// ghostty-hub runs it again a second after it exits.
onNewBuild((from, to) => {
  log.info('new code', { from: from.slice(0, 12), to: to.slice(0, 12) })
  quit()
})
// While dominusd is down the counts stay as they last were, dimmed.
follow({
  snapshot: s => {
    tally = counts(s.agents)
    fitWidth()
    draw()
  },
  down: err => {
    log.warn('counts not followed', { err })
    isDown = true
    draw()
  },
  up: () => {
    isDown = false
    draw()
  },
})
draw()
void readCell()
// Picks up Ghostty attaching and a font size change.
setInterval(() => void readCell(), 3000)
