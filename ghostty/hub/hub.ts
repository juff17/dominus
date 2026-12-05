#!/usr/bin/env node
// The agent hub: every Claude session on the machine, as the H4 design draws
// it, task agents in four lanes and monitors in a strip below. It runs in the
// hub window of the window's outer tmux (layout.conf), next to the rail;
// the agents come from dominusd's snapshot (services/feed.ts).
// This file wires the hub up and runs its loop: the state and what the keys
// do to it are state.ts, drawing view.ts, the open session peek.ts, and
// what the keys do to the world actions.ts.

import { readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { actionsOf, pruneResults } from './actions.ts'
import { logCrashes } from '../core/crash.ts'
import { peekOf } from './peek.ts'
import { CELL_ARGS, parseCell, tmuxOf } from '../core/tmux.ts'
import { type HubPrefs, type HubUi, boardFrame, listFrame, quiet } from './view.ts'
import { type HubEffects, type HubState, type Place, applyFrame, clicks, focusedAgent, inList, initialState, interrupt, lanesShown, onKey, onMouse, onPaste, requestOpen, shownAgents, takeAgents } from './state.ts'
import { seenOverApi } from '../services/agents-client.ts'
import { apiCaller } from '../services/remote.ts'
import { follow } from '../services/feed.ts'
import { attentionTags, brokeTags } from '../agents/classify.ts'
import { onNewBuild } from '../core/build.ts'
import { errCode, logger } from '../core/log.ts'
import { t } from '../core/text.ts'
import { CONF, FORMS, RUN, claudeBin, hubOpen } from '../core/paths.ts'
import { run } from '../core/proc.ts'
import { load as settings } from '../settings/settings.ts'
import { BOARD } from '../tui/gear-art.ts'
import { BOARD_ID, type GearCells, gearCells, gearSender } from '../tui/gear.ts'
import { FOCUS_IN, FOCUS_OFF, FOCUS_ON, FOCUS_OUT } from '../tui/input.ts'
import { noteExpiry } from '../tui/note.ts'
import { P, leave, out, paint, tokens } from '../tui/term.ts'
import { needTerminal, startPane } from '../tui/screen.ts'
import { AGENT_VIEW_KEY, DIAGRAMS_KEY, EDITOR_KEY, NEW_AGENT_KEY, OPEN_AGENT_KEY, PEEK_CLOSING_KEY } from '../core/keys.ts'

const log = logger('hub')
logCrashes(log)

const WIN = Number(process.env.HUB_WIN) || 0
const CLAUDE = claudeBin()
const listCols = () => settings()['hub.listCols']

// AGENT_HUB_TABS_SOCKET points the hub at another tab server, for tests.
const { outer, tabs, probeTabs } = tmuxOf({ log })

const state: HubState = initialState()

const cols = () => process.stdout.columns || 120
const rows = () => process.stdout.rows || 40

// What the state reads of the world, now.
function place(): Place {
  const s = settings()
  return { win: WIN, cols: cols(), peek: peek.current, idleLane: s['hub.idleLane'], boardCols: s['hub.boardCols'] }
}

// How long a note stays in the footer: Settings' hub.noteSecs, unless the
// caller asks for longer (a background start says it's starting until done).
const noteMs = () => settings()['hub.noteSecs'] * 1000
function say(text: string, color: string = P.sub, ms = noteMs()) {
  state.note = { text, color, until: Date.now() + ms }
  draw()
}
// While dominusd is down, that's what the footer says once any other
// note has gone: the board is its last snapshot, and must look it.
let downNote: HubState['note'] = null
const expireNote = noteExpiry(
  () => state.note,
  () => {
    state.note = downNote
  },
  () => draw(),
  note => Math.max(0, note.until - Date.now()),
)

// An action run for a key, a click or a timer: what it returns may be a
// promise, whose rejection is logged rather than crashing the hub.
function background(action: string, act: () => unknown): void {
  try {
    Promise.resolve(act()).catch(err => log.error('action failed', { action, err }))
  } catch (err) {
    log.error('action failed', { action, err })
  }
}

// dominusd, which every act and mark goes through.
const api = apiCaller()
// A mark dominusd didn't take leaves the card in Done: the footer says why.
const markReviewed = (id: string): void =>
  void seenOverApi(api, id).then(r => {
    if (!r.isOk) say(r.message, P.peach)
  })

const peek = peekOf({
  outer,
  tabs,
  probeTabs,
  run,
  say,
  draw,
  agents: () => state.agents,
  // The row under the cursor stays when it's already this agent's: a
  // monitor's row (m:<key>), or its card in a lane, which x would act on.
  select: id => {
    if (focusedAgent(state, place())?.id !== id) state.listSel = id
  },
  focused: () => focusedAgent(state, place()),
  cols,
  listCols,
  win: WIN,
  CONF,
  claude: CLAUDE,
  markReviewed,
  log,
})

const act = actionsOf({
  outer,
  say,
  noteMs,
  agents: () => state.agents,
  focusedFolder: () => focusedAgent(state, place())?.cwd ?? '',
  log,
}, { api })

const fx: HubEffects = {
  place,
  act,
  peek,
  markReviewed,
  workspace: () => outer('select-window', '-t', `layout-${WIN}:work`),
  background,
  tell: text => say(text, P.peach),
  now: Date.now,
  log,
}

// ------------------------------------------------------------ open requests

// The tray asks for an agent's session by writing its id to a file and
// sending OPEN_AGENT_KEY. The file is this window's, so two windows' hubs
// asked at once each open their own.
const REQUEST = hubOpen(WIN)

function readRequest(): string {
  const path = REQUEST
  let id: string
  try {
    id = readFileSync(path, 'utf8').trim()
  } catch (err) {
    if (errCode(err) === 'ENOENT') log.warn('open request missing', { path })
    else log.warn('open request unreadable', { path, err })
    return ''
  }
  try {
    unlinkSync(path)
  } catch (err) {
    log.warn('open request not removed', { path, err })
  }
  return id
}

// ------------------------------------------------------------ the gear

// With nothing running the board shows the gear (view.ts splashFrame,
// tui/gear.ts), its PNGs shared with every window. Known once tmux has a
// client to ask; there's no gear until then.
const gears = gearSender({ dir: join(RUN, 'gear'), frames: [{ id: BOARD_ID, name: 'board', art: BOARD }], log })

async function readCell() {
  if (gears.readCell(parseCell(await outer(...CELL_ARGS)))) draw()
}

// About a quarter of the board's height, in whole multiples of its pixels.
function gear(): GearCells | null {
  const f = gears.fit(cols() - 4, Math.floor(rows() / 4))
  return f && gearCells(BOARD_ID, f)
}

// ------------------------------------------------------------ main

// Whether dominusd has sent a snapshot since the hub started.
let heard = false

function draw() {
  const started = log.enabled('debug') ? performance.now() : 0
  const p = place()
  const list = inList(p)
  const s = settings()
  const prefs: HubPrefs = { shown: lanesShown(p), doneCards: s['hub.doneCards'], monitorRows: s['hub.monitorRows'], broke: brokeTags(), attention: attentionTags() }
  const ui: HubUi = {
    agents: shownAgents(state),
    filter: state.filter,
    filtering: state.filtering,
    filterAt: state.filterAt,
    focus: state.focus,
    selected: state.selected,
    scroll: state.scroll,
    listSel: state.listSel,
    peek: p.peek,
    confirm: state.confirm,
    note: state.note,
    win: WIN,
    now: Date.now(),
    waiting: !heard,
  }
  if (!list && quiet(ui, prefs.shown)) ui.splash = gear()
  const f = (list ? listFrame : boardFrame)(ui, prefs, { w: cols(), h: rows() }, clicks(state, fx))
  applyFrame(state, f)
  paint(f.lines, { before: gears.takeSetup() })
  expireNote()
  if (started) log.debug('redraw', { list, ms: Math.round((performance.now() - started) * 100) / 100 })
}

// The keys layout.conf sends the hub for what other panes ask of it.
const SENT: Record<string, () => void> = {
  [NEW_AGENT_KEY]: () => {
    interrupt(state)
    background('new agent', () => act.newAgent())
  },
  [OPEN_AGENT_KEY]: () => {
    // A question or the filter's typing ends, as for the keys above: the
    // session takes focus, and back in the list j/k are moves again.
    interrupt(state)
    requestOpen(state, readRequest(), fx)
  },
  [DIAGRAMS_KEY]: () => background('diagrams', () => peek.showDiagrams()),
  [EDITOR_KEY]: () => background('editor', () => peek.openEditor()),
  [AGENT_VIEW_KEY]: () => {
    interrupt(state)
    background('agent view', () => peek.agentView())
  },
  [PEEK_CLOSING_KEY]: () => peek.forget(),
}

needTerminal('hub.ts')
function onData(data: Buffer) {
  for (const t of tokens(data)) {
    // tmux drops what a hidden pane sends the terminal, so the gear is sent
    // again each time the hub comes into view. Focus reports are never keys.
    if (t.key === FOCUS_IN) {
      gears.resend()
      background('cell size', readCell)
    } else if (t.key === FOCUS_OUT) continue
    else if (t.key && Object.hasOwn(SENT, t.key)) SENT[t.key]()
    else if (t.mouse) onMouse(state, t.mouse, place(), fx)
    else if (t.paste !== undefined) onPaste(state, t.paste)
    else if (t.key) onKey(state, t.key, place(), fx)
  }
  draw()
}
// Beside an open session the list keeps its width: tmux shares a window
// resize out between the panes, so the hub puts its own width back, as the
// rail does. Not once the session's pane is gone, when the hub should widen.
async function onResize() {
  // A font size change resizes the pane too.
  background('cell size', readCell)
  draw()
  const p = peek.current
  if (p && cols() !== listCols() && (await peek.paneAlive(p.pane)))
    await outer('resize-pane', '-t', process.env.TMUX_PANE ?? '', '-x', String(listCols()))
}
const bye = (signal: NodeJS.Signals) => {
  log.info('stopped', { signal })
  out(FOCUS_OFF)
  leave()
  process.exit(0)
}
log.info('started', { win: WIN })
// On a new commit (a pull, a merge) the hub starts again on its code:
// ghostty-hub runs it again a second after it exits.
onNewBuild((from, to) => {
  log.info('new code', { from: from.slice(0, 12), to: to.slice(0, 12) })
  bye('SIGHUP')
})
pruneResults(FORMS, Date.now(), log)
startPane({ onData, onResize: () => background('resize', onResize), quit: bye, onEnter: FOCUS_ON })
background('cell size', readCell)
// The board follows dominusd's snapshot. While dominusd is down the board
// stays as it last was, and the footer says so until it answers again.
const DOWN_MS = 24 * 3600 * 1000
follow({
  snapshot: s => {
    heard = true
    takeAgents(state, s.agents, fx)
    draw()
  },
  down: err => {
    say(t('hub.notes.apiDown', { err }), P.peach, DOWN_MS)
    downNote = state.note
  },
  up: () => {
    downNote = null
    say(t('hub.notes.apiUp'), P.green)
  },
})
draw()
background('session taken back', () => peek.findPeek().then(draw))
setInterval(() => {
  background('new agent result', () => act.adoptResult())
  draw()
}, 1000)
setInterval(() => background('session followed', () => peek.watchPeek()), 400)
