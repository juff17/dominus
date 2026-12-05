// The open session beside the list (the "peek"): a pane in the hub's window
// that attaches to an agent's tmux tab through its own session, grouped
// with the hub's tab session, so looking at a tab here doesn't switch tabs
// in the workspace and a tab opened here stays out of it. A background
// agent opens with `claude attach`. This file is the pane's life: opening,
// reusing, splitting, following and closing it. Going to an agent elsewhere
// (its workspace tab, its diagrams, the editor) is peek-nav.ts.

import { join } from 'node:path'

import type { Agent } from '../agents/classify.ts'
import type { Fields, Logger } from '../core/log.ts'
import { type Runner, shWord } from '../core/proc.ts'
import { t } from '../core/text.ts'
import { type Tmux, activeWindow, markedPane } from '../core/tmux.ts'
import { P } from '../tui/term.ts'
import { type Navigation, navigationOf, peekSession } from './peek-nav.ts'

// A note in the hub's footer: `ms` how long it stays.
export type Say = (text: string, color?: string, ms?: number) => void
export type HubLog = Pick<Logger, 'enabled' | 'debug' | 'info' | 'warn' | 'error'>
// `window` is the tab's window id; null for `claude attach`.
export type Peek = { pane: string; id: string | null; window: string | null }

// How long a preview stays on screen, still shown, before it counts as read.
export const LOOKED_MS = 3000

export type PeekDeps = {
  outer: Tmux
  tabs: Tmux
  probeTabs: Tmux
  run: Runner
  say: Say
  draw: () => void
  // The latest agents from dominusd.
  agents: () => Agent[]
  select: (id: string) => void
  focused: () => Agent | null
  cols: () => number
  listCols: () => number
  // HUB_WIN, the Ghostty window; 0 outside a layout.
  win: number
  CONF: string
  claude: string
  markReviewed: (id: string) => void
  log: HubLog
  env?: Record<string, string | undefined>
  // How long the list's selection rests before the open session follows it.
  previewMs?: number
  // How long a preview is on screen, still shown, before it counts as read.
  lookedMs?: number
}

export type PeekController = Navigation & {
  readonly current: Peek | null
  openSession(a: Agent | null): Promise<void>
  preview(): void
  showSelected(): Promise<void>
  showInstead(a: Agent): Promise<void>
  opensHere(a: Agent): boolean
  agentView(): Promise<void>
  paneAlive(id: string): Promise<boolean>
  closePeek(): Promise<void>
  forget(): void
  findPeek(): Promise<void>
  watchPeek(): Promise<void>
}

export function peekOf(deps: PeekDeps): PeekController {
  const session = sessionPaneOf(deps, { toWorkspace: (a, pane) => nav.toWorkspace(a, pane) })
  const nav = navigationOf(deps, { current: () => session.current, paneAlive: id => session.paneAlive(id), openSession: a => session.openSession(a) })
  return Object.assign(session, nav)
}

// What has `a` open beside the list rather than in the workspace: a hub
// tab, or a background agent's job.
const showsTab = (a: Agent) => Boolean(a.pane?.win && a.pane.window)
export const opensHere = (a: Agent): boolean => (a.pane ? Boolean(a.pane.hub) && showsTab(a) : Boolean(a.jobId))

// What the pane runs to show `a`: its tab, or `claude attach` for a job.
// Each word is quoted when it needs to be, as tmux hands the command to sh.
function attachCmd(bin: string, a: Agent): string | null {
  if (showsTab(a)) return `${shWord(bin)} peek ${shWord(a.pane?.win)} ${shWord(a.pane?.window)}`
  if (a.jobId) return `${shWord(bin)} attach ${shWord(a.jobId)}`
  return null
}

type Elsewhere = Pick<Navigation, 'toWorkspace'>

function sessionPaneOf(deps: PeekDeps, elsewhere: Elsewhere): Omit<PeekController, keyof Navigation> {
  const { outer, tabs, probeTabs, say, draw, agents, select, focused, cols, listCols, CONF, markReviewed, log, env = process.env, previewMs = 150, lookedMs = LOOKED_MS } = deps
  let peek: Peek | null = null
  // An open in flight, which a second waits out rather than opening into the
  // same pane; and a follow in flight, which the 400 ms tick waits for.
  let opening = false
  let watching = false
  let previewTimer: ReturnType<typeof setTimeout> | null = null
  let lookedTimer: ReturnType<typeof setTimeout> | null = null
  // The agent of the session last open, for Ctrl+Shift+A to open again.
  let lastId: string | null = null
  // Fields are built only when debug is on: several of these run every tick.
  const debug = (message: string, fields: () => Fields) => {
    if (log.enabled('debug')) log.debug(message, fields())
  }
  const opened = (a: Agent, fields: Fields) => log.info('session opened', { id: a.id, ...fields })
  const bin = join(CONF, 'bin', 'ghostty-hub')
  // The window names its open session in @peek_pane, for layout.conf's keys
  // (Ctrl+Shift+B closes it from any pane), and while one is open draws a
  // status line over each pane, blue over the focused one (layout.conf's
  // pane-border-format): the divider between list and session borders
  // both, so it can't show which has focus.
  const markPeek = (pane: string) =>
    outer('set', '-w', '-t', pane, '@peek_pane', pane, ';', 'set', '-w', '-t', pane, 'pane-border-status', 'top')
  const unmarkPeek = () => {
    const hub = env.TMUX_PANE ?? ''
    return outer('set', '-wu', '-t', hub, '@peek_pane', ';', 'set', '-wu', '-t', hub, 'pane-border-status')
  }

  // One open at a time: `run` waits for none in flight, then holds it. One
  // asked for meanwhile (the tray's Go during a preview) opens after it, the
  // last asked winning, rather than being lost.
  let next: Agent | null = null
  async function exclusively(run: () => Promise<void>) {
    opening = true
    try {
      await run()
    } finally {
      opening = false
      const a = next
      next = null
      if (a) void openSession(a)
    }
  }

  async function openSession(a: Agent | null) {
    if (!a) return
    if (opening) {
      next = a
      return
    }
    cancelPreview()
    await exclusively(() => open(a))
  }

  // Moving through the list beside an open session shows each agent in it
  // as you go, once the selection rests, so a run of j/k doesn't restart
  // the pane for every agent passed. Focus stays in the list. A workspace
  // tab doesn't open in the hub, so the session stays as it was on one.
  function preview() {
    if (!peek) return
    cancelPreview()
    previewTimer = setTimeout(() => {
      previewTimer = null
      showSelected().catch(err => log.error('session not shown', { err }))
    }, previewMs)
  }

  function cancelPreview() {
    if (previewTimer) clearTimeout(previewTimer)
    previewTimer = null
  }

  async function showSelected() {
    const a = focused()
    if (!peek || !a || a.id === peek.id || !opensHere(a)) return
    if (opening) return preview()
    // Taken before the pane check, so a key pressed while it runs can't open
    // a second agent into the same pane.
    const p = peek
    await exclusively(async () => {
      if (await paneAlive(p.pane)) await open(a, false)
    })
  }

  // The open session moves to `a`, focus staying where it is: the list, when
  // the agent it showed is closing.
  async function showInstead(a: Agent) {
    if (!peek || opening) return
    cancelPreview()
    // The cursor goes with it now, before tmux has opened it, so a key
    // pressed meanwhile moves on from there.
    select(a.id)
    await exclusively(() => open(a, false))
  }

  // Ctrl+Shift+A: the session beside the list, with focus in it. layout.conf
  // focuses one that's open itself; with none, the hub opens the last one
  // again, else the selected agent when it opens here.
  async function agentView() {
    if (peek && (await paneAlive(peek.pane))) {
      await outer('select-pane', '-t', peek.pane)
      return
    }
    const last = lastId ? agents().find(a => a.id === lastId) : undefined
    const a = [last, focused()].find((x): x is Agent => Boolean(x && opensHere(x)))
    debug('agent view', () => ({ id: a?.id ?? null, last: lastId }))
    if (!a) return say(t('hub.notes.nothingToView'))
    await openSession(a)
  }

  // A background agent has no tab session for Ctrl+Shift+T to add a tab to,
  // so its pane names the agent's folder (@peek_bg), where layout.conf opens
  // a terminal in a popup instead (bin/ghostty-term). A tab's pane names
  // none, so the key opens a tab beside it as usual. Only that key is the
  // worse for a failure here, so it's logged and the session still shows.
  async function nameFolder(pane: string, a: Agent) {
    const r = showsTab(a) ? await outer('set', '-pu', '-t', pane, '@peek_bg') : await outer('set', '-p', '-t', pane, '@peek_bg', a.cwd || env.HOME || '/')
    if (!r.ok) log.warn('session folder not named', { id: a.id, pane, err: r.err })
  }

  // A workspace tab isn't among the hub's tabs, so opening one goes to it in
  // the workspace instead. `focusPane` false keeps focus where it is (the
  // list, as you move in it). The session counts as looked at only once
  // it's on screen.
  async function open(a: Agent, focusPane = true) {
    if (a.pane && !a.pane.hub) return elsewhere.toWorkspace(a, a.pane)
    if (!env.TMUX) {
      opened(a, { ok: false, reason: 'not in tmux' })
      return say(t('hub.notes.noTmuxSession'), P.red)
    }
    const cmd = attachCmd(bin, a)
    if (!cmd) {
      opened(a, { ok: false, reason: 'outside the layout' })
      return say(t('hub.notes.outsideLayout', { title: a.title }), P.peach)
    }
    if (!peek) await findPeek()
    const shown = peek && (await paneAlive(peek.pane)) ? await reuse(peek, a, cmd, focusPane) : await split(a, cmd, focusPane)
    if (!shown) return
    if (lookedTimer) clearTimeout(lookedTimer)
    lookedTimer = null
    if (a.id && focusPane) markReviewed(a.id)
    else if (a.id) {
      const id = a.id
      lookedTimer = setTimeout(() => {
        lookedTimer = null
        if (peek?.id === id) markReviewed(id)
      }, lookedMs)
      lookedTimer.unref?.()
    }
    // An open you asked for takes the cursor to it. A preview follows the
    // cursor, which may have moved on while tmux opened it: moving it back
    // would undo that key, and the next one would act on this agent.
    if (focusPane) select(a.id)
    draw()
  }

  // A tab of the session the pane already shows is one tab switch away;
  // anything else (a background agent, another window's tab) restarts it.
  async function reuse(p: Peek, a: Agent, cmd: string, focusPane: boolean): Promise<boolean> {
    const switched = Boolean(a.pane?.window && p.window && (await probeTabs('select-window', '-t', `=${peekSession(p.pane)}:${a.pane.window}`)).ok)
    if (!switched) {
      const respawned = await outer('respawn-pane', '-k', '-t', p.pane, cmd)
      if (!respawned.ok) {
        opened(a, { ok: false, how: 'respawn', pane: p.pane, err: respawned.err })
        say(t('hub.notes.openFailed', { err: respawned.err }), P.red)
        return false
      }
      await nameFolder(p.pane, a)
    }
    if (focusPane) await outer('select-pane', '-t', p.pane)
    p.id = a.id
    p.window = a.pane?.window ?? null
    opened(a, { ok: true, how: switched ? 'switched' : 'respawned', pane: p.pane, focus: focusPane })
    return true
  }

  async function split(a: Agent, cmd: string, focusPane: boolean): Promise<boolean> {
    const size = Math.max(20, cols() - listCols() - 1)
    const made = await outer('split-window', '-h', ...(focusPane ? [] : ['-d']), '-t', env.TMUX_PANE ?? '', '-l', String(size), '-P', '-F', '#{pane_id}', cmd)
    if (!made.ok) {
      opened(a, { ok: false, how: 'split', err: made.err })
      say(t('hub.notes.openFailed', { err: made.err }), P.red)
      return false
    }
    const p: Peek = { pane: made.out.trim(), id: a.id, window: a.pane?.window ?? null }
    peek = p
    await outer('set', '-p', '-t', p.pane, '@peek', '1')
    if (!showsTab(a)) await nameFolder(p.pane, a)
    await markPeek(p.pane)
    opened(a, { ok: true, how: 'split', pane: p.pane })
    return true
  }

  // tmux display exits 0 with empty output for a pane that's gone, so the
  // answer is whether it names the pane.
  async function paneAlive(id: string) {
    return (await outer('display', '-p', '-t', id, '#{pane_id}')).out.trim() === id
  }

  // Lets go of the open session, remembering its agent for Ctrl+Shift+A.
  function drop() {
    cancelPreview()
    if (peek?.id) lastId = peek.id
    peek = null
  }

  async function closePeek() {
    if (!peek) return
    const p = peek.pane
    drop()
    debug('session closed', () => ({ pane: p }))
    await outer('kill-pane', '-t', p)
    await forgetPeek(p)
    draw()
  }

  // The window stops naming `pane` as its open session (layout.conf's keys
  // read @peek_pane). Not once a newer session has taken its place while
  // the caller waited on tmux: only this hub sets the option, and it sets
  // `peek` first, so a peek on another pane means the option is that one's.
  async function forgetPeek(pane: string) {
    if (peek && peek.pane !== pane) return
    await unmarkPeek()
  }

  // The closing key: the pane is on its way out, so the hub only lets go.
  function forget() {
    if (!peek) return
    const { pane } = peek
    debug('session closing', () => ({ pane }))
    drop()
    forgetPeek(pane).catch(err => log.warn('session not forgotten', { pane, err }))
  }

  // The hub restarts in a loop (bin/ghostty-hub), and a new one starts with
  // no open session in mind while the old one's pane may still be beside it.
  // That pane is marked @peek, so the hub takes it back rather than splitting
  // off a second one. With none, the window's @peek_pane can still name one
  // that closed while no hub ran (Ctrl+] kills it, and only the hub unsets
  // the option), which would leave layout.conf's keys aiming at a dead pane.
  async function findPeek() {
    if (peek || !env.TMUX) return
    const rows = (await outer('list-panes', '-t', env.TMUX_PANE ?? '', '-F', '#{pane_id} #{@peek} #{@peek_pane}')).out
    const pane = markedPane(rows)
    if (!pane) {
      // Only when the window still names one (every open would otherwise
      // cost a tmux call), and only while no session was opened during the
      // call above.
      const named = rows.split('\n').some(l => l.split(' ')[2])
      if (named && !peek) await unmarkPeek()
      return
    }
    // The window the pane shows, when it shows a tab; empty for `claude attach`.
    const shown = await probeTabs('list-windows', '-t', `=${peekSession(pane)}`, '-F', '#{window_active} #{window_id}')
    const window = shown.ok ? activeWindow(shown.out) : null
    const p: Peek = { pane, id: agentIn(window)?.id ?? null, window }
    peek = p
    debug('session taken back', () => ({ pane, window, id: p.id }))
    await markPeek(pane)
  }

  const agentIn = (window: string | null) => (window ? agents().find(a => a.pane?.window === window) : undefined)

  // Drops the open session once its pane is gone, and moves the list's
  // selection to the agent of a tab you switch to in it. A tick runs every
  // 400 ms and tmux can take longer, so one waits for the last.
  async function watchPeek() {
    if (!peek || watching) return
    watching = true
    try {
      await follow(peek)
    } finally {
      watching = false
    }
  }

  async function follow(p: Peek) {
    if (!(await paneAlive(p.pane))) {
      if (peek === p) drop()
      debug('session pane gone', () => ({ pane: p.pane }))
      await forgetPeek(p.pane)
      return draw()
    }
    // Another session opened while tmux answered: this one's agent is no
    // longer the list's to select.
    if (peek !== p || !p.window) return
    // Its agent by its tab, while dominusd hasn't named it yet: one taken back
    // at startup may predate the first snapshot from dominusd.
    if (!p.id || !agents().some(a => a.id === p.id)) {
      const a = agentIn(p.window)
      if (a) {
        p.id = a.id
        select(a.id)
        draw()
      }
    }
    const name = peekSession(p.pane)
    const was = p.window
    const [shownSession, win] = (await tabs('display', '-p', '-t', `=${name}:`, '#{session_name} #{window_id}')).out.trim().split(' ')
    // A tab switch (reuse) while tmux answered: what it read is older.
    if (peek !== p || p.window !== was || shownSession !== name || !win || win === p.window) return
    p.window = win
    const a = agentIn(win)
    p.id = a?.id ?? null
    debug('session tab followed', () => ({ pane: p.pane, window: win, id: p.id }))
    if (a) select(a.id)
    draw()
  }

  return {
    get current() {
      return peek
    },
    openSession,
    preview,
    showSelected,
    showInstead,
    opensHere,
    agentView,
    paneAlive,
    closePeek,
    forget,
    findPeek,
    watchPeek,
  }
}
