#!/usr/bin/env node
// The Diff mode in the viewer pane. This file wires the keys, the terminal
// and the timers; draw.ts draws the frame, effects.ts reads tmux and git,
// diff.ts parses what git says.

import { logger } from '../../core/log.ts'
import { t } from '../../core/text.ts'
import { modeHeader, switchCol } from '../../tui/chrome.ts'
import { type Mouse, leftPress } from '../../tui/input.ts'
import { leave, needTerminal, paint, startPane } from '../../tui/screen.ts'
import { logCrashes } from '../logging.ts'
import { type BodyRow, bodyRows as listRows, clampScroll, keyAction, modeAt as modeIn, parseInput, scrollLines } from './diff.ts'
import { type Shown, TOP, bodyHeight as drawnHeight, frame } from './draw.ts'
import { createState, diffEffects, world } from './effects.ts'
import { paneModes, tabs as modeTabs } from '../modes.ts'
import { onTabChanged } from '../tab.ts'
import { wheelOf, wheelStep } from '../../tui/wheel.ts'
import { debounce } from '../shared/debounce.ts'

const log = logger('diff')
logCrashes(log)

const DIR = process.argv[2] || process.cwd()
const [TABS_SOCKET = '', TABS_SESSION = ''] = (process.env.DV_TABS ?? '').split(':')
const PANE = paneModes(t('settings.modes.diff.name'))
const MODES = modeTabs(PANE).map(t => t.label)
const REFRESH_MS = 1000
// A drag resizes the pane many times a second.
const RESIZE_SETTLE_MS = 150
// No bracketed paste: a paste comes in as keys.
const SCREEN = { drag: true, paste: false }

const s = createState()
const fx = diffEffects(s, { dir: DIR, tabsSocket: TABS_SOCKET, tabsSession: TABS_SESSION, pane: process.env.TMUX_PANE ?? '' }, { ...world(), draw })
// What the last frame showed, which a click goes by (draw.ts Shown).
let shown: Shown = { rows: [], files: [], scroll: 0 }

function moveCursor(i: number): void {
  if (s.files.length === 0) return
  s.cursor = Math.max(0, Math.min(i, s.files.length - 1))
  s.follow = true
  draw()
}

function toggleOpen(i = s.cursor): void {
  const file = s.files[i]
  if (!file) return
  s.cursor = i
  s.openPath = s.openPath === file.path ? '' : file.path
  s.openRows = []
  s.lastDiff = ''
  s.follow = true
  draw()
  void fx.refresh()
}

function scrollBy(by: number): void {
  // No list under a message to scroll.
  if (s.message) return
  s.scroll = clampScroll(s.scroll + by, bodyRows().length, bodyHeight())
  s.follow = false
  draw()
}

const bodyHeight = (): number => drawnHeight(process.stdout.rows)
const width = (): number => process.stdout.columns

const bodyRows = (): BodyRow[] => listRows(s.files, s.openPath, s.openRows)

const header = (): string => modeHeader(MODES, PANE.at, PANE.next, Math.max(1, switchCol(width())))

function draw(): void {
  const f = frame(s, width(), process.stdout.rows, header())
  s.scroll = f.scroll
  shown = f.shown
  paint(f.lines, { clear: true })
}

// The terminal goes back in the 'exit' handler set beside enter().
function quit(code = 0): never {
  process.exit(code)
}

const modeAt = (col: number): number => modeIn(MODES, col)

function onMouse(mouse: Mouse): void {
  const { button, x, y } = mouse
  if (wheelOf(button)) {
    const step = wheelStep(button)
    if (step) scrollBy(step * scrollLines())
    return
  }
  if (!leftPress(mouse)) return
  if (y === 1) {
    const code = PANE.exitOf(modeAt(x))
    if (code) quit(code)
    return
  }
  if (y < TOP || y >= TOP + bodyHeight()) return
  const r = shown.rows[shown.scroll + y - TOP]
  if (r?.kind !== 'file') return
  const path = shown.files[r.i]?.path
  const i = s.files.findIndex(f => f.path === path)
  if (i >= 0) toggleOpen(i)
}

function onKey(key: string): void {
  const act = keyAction(key, Math.max(1, Math.floor(bodyHeight() / 2)))
  if (!act) return
  if (act[0] === 'quit') quit(PANE.quit)
  else if (act[0] === 'next') PANE.next && quit(PANE.next)
  else if (act[0] === 'toggle') toggleOpen()
  else if (act[0] === 'move') moveCursor(s.cursor + act[1])
  else scrollBy(act[1])
}

function onInput(data: Buffer): void {
  for (const tok of parseInput(data)) {
    if (tok.mouse) onMouse(tok.mouse)
    else onKey(tok.key ?? '')
  }
}

needTerminal('diff-view')
// On every exit, a crash too: otherwise the alt screen and mouse reporting
// stay on, and a click answers bin/ghostty-viewer's "press any key".
process.on('exit', () => leave(SCREEN))
// Drawn at each size; tmux and git are asked once a drag has settled.
const readShown = debounce(() => void fx.readShown(), RESIZE_SETTLE_MS)
const resized = (): void => {
  draw()
  readShown()
}
startPane({ onData: onInput, onResize: resized, quit: () => quit(), screen: SCREEN })
draw()
void fx.readShown()
void fx.refresh()
setInterval(() => void fx.refresh(), REFRESH_MS)
onTabChanged(() => void fx.refresh(), log)
