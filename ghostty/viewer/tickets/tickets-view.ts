#!/usr/bin/env node
// The Alt+J overlay (bin/ghostty-tickets): your team's sprint board in two
// lanes, Unassigned and Mine, and a key to hand a ticket to an agent.
//   tickets-view.ts <client> <layout session>
//
// This file wires the keys, the terminal and the timers; keys.ts says what
// each key does to the state, draw.ts draws it, effects.ts asks dominusd for
// the board and does what touches this terminal.

import { errorMessage, logger } from '../../core/log.ts'
import { tilde } from '../../core/paths.ts'
import { t } from '../../core/text.ts'
import { load as settings } from '../../settings/settings.ts'
import { type Overlay, openOverlay } from '../../tui/overlay.ts'
import { tokens } from '../../tui/term.ts'
import { logCrashes } from '../logging.ts'
import { frame } from './draw.ts'
import { ticketsEffects, world } from './effects.ts'
import { prefsOf } from '../../services/tickets/service.ts'
import { start } from '../../services/tickets/board.ts'
import { mayClose, onKey, onPaste } from './keys.ts'
import { expireNotes } from '../shared/note.ts'
import { outside } from '../../tui/screen.ts'

const log = logger('tickets')
logCrashes(log)

const [client = '', layout = ''] = process.argv.slice(2)
// How often the agents on the cards, and the board dominusd has, are read.
const AGENTS_MS = 2000
const NOTE_MS = 4000

const w = world()
// Nothing is known until dominusd answers: the setup screen says it's checking.
const s = start({ env: { JIRA_SITE: false, JIRA_EMAIL: false, JIRA_API_TOKEN: false, JIRA_TOKEN_KIND: false }, board: '', team: '', mcp: null, check: { state: 'running' } }, prefsOf(settings()))

const ov: Overlay = openOverlay({ name: 'tickets', key: 'keys.jira', box: () => ({ w: '90%', h: '85%' }) })

function draw() {
  const f = frame(s, ov.size(), Date.now(), tilde(w.envFile))
  s.firstCol = f.firstCol
  ov.paint(f.lines, f.title)
  expireNote()
}

// A footer note goes this long after it first shows, unless a key or a newer
// note has replaced it by then.
const expireNote = expireNotes(s, draw, NOTE_MS)

const fx = ticketsEffects(s, { ...w, draw, quit: () => ov.quit(), outside }, { client, layout })
const loaded = fx.load().then(() => log.info('tickets opened', { screen: s.screen, cached: !!s.board }))

// An effect never rejects into the event loop, where logCrashes would close
// the popup: what escaped it is logged and shown.
function safely(what: string, run: Promise<void>): void {
  run.catch((err: unknown) => {
    log.error('action failed', { do: what, err: errorMessage(err) })
    s.note = { text: errorMessage(err), tone: 'bad' }
    try {
      draw()
    } catch (again) {
      log.error('draw failed', { err: errorMessage(again) })
    }
  })
}

// Closing waits for an agent being started, so it gets linked to its card;
// asked again meanwhile, it closes at once.
let leaving = false
function close(): void {
  if (leaving || !fx.busy()) {
    ov.quit()
    return
  }
  leaving = true
  s.note = { text: t('tickets.notes.closing'), tone: 'working' }
  void fx.settled().then(() => ov.quit())
}

ov.start(data => {
  for (const tok of tokens(data)) {
    if (tok.paste !== undefined) onPaste(s, tok.paste)
    else if (tok.mouse) {
      if (ov.mouse(tok.mouse) === 'close' && mayClose(s)) close()
    } else if (ov.closes(tok.key ?? '') && mayClose(s)) close()
    else {
      const act = onKey(s, tok.key ?? '')
      safely(act?.do ?? 'key', fx.run(act))
    }
  }
  draw()
}, draw)

// Once the board dominusd had is on screen, it's asked to fetch it again, or
// to check the setup while something is missing.
safely('refresh', loaded.then(() => fx.refresh(true)))
setInterval(() => {
  fx.agents()
  if (!fx.busy()) safely('pull', fx.pull())
}, AGENTS_MS)
// Only while it's open, with a little jitter so many popups don't ask at once.
const every = Math.max(30, settings()['tickets.refreshSecs']) * 1000
setInterval(() => {
  if (s.screen === 'board') safely('refresh', fx.refresh(false))
}, every + Math.round((Math.random() - 0.5) * every * 0.2))
