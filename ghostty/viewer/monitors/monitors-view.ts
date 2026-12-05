#!/usr/bin/env node
// The Alt+M overlay (bin/ghostty-monitors): Running with the approvals
// panel, PRs & MRs, Pipelines and Logs.
//   monitors-view.ts <layout session>                      open on Running
//   monitors-view.ts <layout session> --approval <id>      the panel on that proposal (the tray's Review and Edit)
//   monitors-view.ts <layout session> --approvals          the panel on the oldest one waiting (Alt+A)
//
// This file wires the keys, the terminal and the timers; state.ts holds the
// state and what each key does, draw.ts draws it, effects.ts does what
// touches the world.


import { type Pasted, attachFiles, imageFiles, imagesDir, pasteImage } from '../../core/images.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { t } from '../../core/text.ts'
import { load as settings } from '../../settings/settings.ts'
import { type Overlay, closes, openOverlay } from '../../tui/overlay.ts'
import { tokens } from '../../tui/term.ts'
import type { Token } from '../../tui/input.ts'
import { logCrashes } from '../logging.ts'
import { startOptions } from './options.ts'
import { frame } from './draw.ts'
import { agentsFeed } from '../../services/feed.ts'
import { monitorsEffects, world } from './effects.ts'
import { keyReader } from './keys.ts'
import { type Act, attachImage, openOldest, openOn, paste, start, takesImages } from './state.ts'
import { expireNotes } from '../shared/note.ts'
import { outside } from '../../tui/screen.ts'
import { CTRL_V } from '../../tui/input.ts'

const log = logger('monitors')
logCrashes(log)

const [layout = '', how = '', id = ''] = process.argv.slice(2)
// The agents are a cached copy of dominusd's, so a look costs nothing.
const AGENTS_MS = 2000

const v = settings()
const s = start(startOptions(v))

// Typed, so TypeScript knows ov.quit() doesn't come back.
const ov: Overlay = openOverlay({ name: 'monitors', key: 'keys.monitors', box: () => ({ w: '90%', h: '85%' }) })

// Drawing decides the scroll positions and how much of a proposal has been
// seen, so they are written back to the state here.
function draw() {
  const f = frame(s, ov.size())
  if (s.view === 'running') s.run.scroll = f.scroll
  else if (s.view === 'prs') s.prs.scroll = f.scroll
  else if (s.view === 'pipes') s.pipes.scroll = f.scroll
  const ap = s.panel?.ap
  const drawn = f.approvals
  if (ap && drawn) {
    if (ap.diff && drawn.diffScroll !== null) ap.diff.scroll = drawn.diffScroll
    if (drawn.seen) Object.assign(ap, { scroll: drawn.scroll }, drawn.seen)
  }
  ov.paint(f.lines, f.title)
  expireNote()
}

// A footer note goes this long after it first shows, unless a key or a newer
// note has replaced it by then.
const expireNote = expireNotes(s, draw)

// The agents as dominusd sends them, which also says when it stopped
// answering: Running is then its last list, and the footer says so.
const feed = agentsFeed()
const w = world(undefined, undefined, feed)
const fx = monitorsEffects(s, { ...w, draw, quit: () => ov.quit(), outside }, { layout })
const loaded = fx.load()
// The panel opens once dominusd has said which agents there are: before
// that every proposal would sit on a stand-in row, and the panel empty
// itself when the agents came.
void fx.ready().then(() => {
  // With dominusd down there's no list to open on: saying none waits would
  // be wrong.
  if (how && feed.isDown()) s.note = { text: t('monitors.notes.apiDown'), tone: 'warn' }
  // No list came: why, rather than "nothing is waiting".
  else if (how && w.proposalsError()) s.note = { text: w.proposalsError(), tone: 'bad' }
  else if (how === '--approval') openOn(s, id)
  else if (how === '--approvals') openOldest(s)
  log.info('monitors opened', { hosts: s.hosts.length, agents: s.agents.length, proposals: s.proposals.length, approval: how ? id || 'oldest' : undefined })
  draw()
})

// An image pasted into the brief or Watch for, or why it couldn't be.
function attach(r: Pasted): void {
  if ('error' in r) s.note = { text: r.error, tone: 'warn' }
  else attachImage(s, r.image)
}

// Closing waits for monitors being started, so each is recorded; asked
// again meanwhile, it closes at once.
let leaving = false
function close(): void {
  if (leaving || !fx.busy()) {
    ov.quit()
    return
  }
  leaving = true
  s.note = { text: t('monitors.notes.closing'), tone: 'warn' }
  void fx.settled().then(() => ov.quit())
}

// An action never rejects into the event loop: what escaped its effects is
// logged and shown.
function act(a: Act): Promise<void> {
  return fx.run(a).catch((err: unknown) => {
    log.error('action failed', { do: a?.do, err: errorMessage(err) })
    s.note = { text: errorMessage(err), tone: 'bad' }
    draw()
  })
}

// A paste that names image files only attaches them, as in New agent.
function input(tok: Token): boolean {
  if (tok.paste !== undefined) {
    const files = takesImages(s) ? imageFiles(tok.paste) : []
    if (files.length) for (const r of attachFiles(files, imagesDir('agent'))) attach(r)
    else paste(s, tok.paste)
    return true
  }
  if (tok.key !== CTRL_V || !takesImages(s)) return false
  attach(pasteImage(imagesDir('agent')))
  return true
}

const take = keyReader(s, {
  // Alt+M closes it, and so does Alt+A, which may have opened it.
  closes: key => ov.closes(key) || closes(key, 'keys.approvals'),
  clickCloses: m => ov.mouse(m) === 'close',
  close,
  closeWhenDone: () => fx.closeWhenDone(),
  input,
  act,
  draw,
})

// The tokenizer holds a paste or a character cut between two reads.
ov.start(data => take(tokens(data)), draw)

// Once what dominusd had is on screen, it's asked to fetch again.
void loaded.then(() => {
  void act({ do: 'refresh' })
  void fx.readLogsWorld()
})
setInterval(() => {
  fx.agents()
  fx.proposals()
  // The log form's sources, until one read works (dominusd restarting when
  // the popup opened): else it says "Checking sources…" for good.
  if (s.logs.blocked === null) void fx.readLogsWorld()
  if (feed.isDown() && !s.note) s.note = { text: t('monitors.notes.apiDown'), tone: 'warn' }
  draw()
}, AGENTS_MS)
// Only while it's open: it never refreshes in the background.
setInterval(() => void act({ do: 'refresh' }), Math.max(15, v['monitors.refreshSecs']) * 1000)
