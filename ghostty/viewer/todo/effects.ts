// Everything the Todo pane does to the world. The list is dominusd's, read
// and changed through its API (services/todos/client.ts), which runs the
// filer and the hand-offs too; tmux, git and the clipboard are this
// terminal's. todoEffects() takes the world (world()) and the view's say,
// draw, confirm and quit as `io`, so tests can hand it fakes.

import { existsSync } from 'node:fs'
import { basename } from 'node:path'

import { type Image, type Pasted, attachFiles, pasteImage, sweepImages } from '../../core/images.ts'
import { logger } from '../../core/log.ts'
import { t } from '../../core/text.ts'
import { LAYOUT_SOCKET, claudeBin } from '../../core/paths.ts'
import { type Runner, run } from '../../core/proc.ts'
import { type Tmux, tmuxOf } from '../../core/tmux.ts'
import { type Work, workSet } from '../../core/work.ts'
import { agentsFeed } from '../../services/feed.ts'
import type { Agent } from '../../agents/classify.ts'
import { chosenFolderSetting, load as loadSettings } from '../../settings/settings.ts'
import type { Settings } from '../../settings/catalog.ts'
import type { Hint } from '../../tui/chrome.ts'
import { go as openInHub } from '../../services/navigate.ts'
import { type Failing, failing } from '../logging.ts'
import { type Panes, type State, type TabPane, selectable } from './state.ts'
import { type Here, IMAGES_DIR, IMAGES_KEPT_MS, type Item, type RepoPlace, handoffHere, imagesOf, repoOf } from '../../services/todos/store.ts'
import * as tabs from './tabs.ts'
import * as ui from './todo-ui.ts'
import type { HandoffHow } from '../../services/todos/work.ts'
import { addOverApi, changeOverApi, deleteOverApi, fileOverApi, handOffOverApi, retryOverApi, todosOverApi } from '../../services/todos/client.ts'
import { type Caller, apiCaller } from '../../services/remote.ts'
import type { Result } from '../../services/result.ts'
import { tabFolder } from '../shared/tab-folder.ts'
import { type Tone, noteOf } from '../shared/note.ts'

const log = logger('todo')

export type World = {
  api: Caller
  run: Runner
  exists: (path: string) => boolean
  agents: () => Agent[]
  openInHub: typeof openInHub
  repoOf: (dir: string) => Promise<RepoPlace>
  settings: () => Settings
  // Ctrl+V's image, and pasted image files, saved where todos keep them.
  pasteImage: () => Pasted
  attachFiles: (files: readonly string[]) => Pasted[]
  // The claude a reopened tab runs.
  claude: () => string
}

export type View = {
  say: (text: string, tone?: Tone) => void
  draw: () => void
  confirm: (text: string, yes: () => void, key: string, answers: Hint[]) => void
  quit: (code?: number) => void
}

export type Io = World & View

export const world = (): World => ({
  api: apiCaller(),
  run,
  exists: existsSync,
  agents: (() => {
    const latest = agentsFeed()
    return () => latest() ?? []
  })(),
  openInHub,
  repoOf,
  settings: loadSettings,
  pasteImage: () => pasteImage(IMAGES_DIR),
  attachFiles: files => attachFiles(files, IMAGES_DIR),
  claude: () => claudeBin(),
})

// What tmux says when there's no server on the socket at all.
const NO_SERVER = /no server running|No such file or directory|Connection refused/

// `refreshing` is when the refresh under way started (0 for none) and
// `refreshRun` counts them, so one that hung can be given up on; `pulls`
// counts the list's reads and `shown` is the latest one applied, so an older
// answer never replaces a newer; `work` is what quitting waits for.
type Ctx = {
  s: State
  io: Io
  tabs: Tmux
  outer: Tmux
  probeTabs: Tmux
  polls: Failing
  refreshing: number
  refreshRun: number
  pulls: number
  shown: number
  work: Work
}

// ---- Reading the world ----

// A tmux call gets this long, so a wedged server can't hold every later
// refresh back.
const TMUX_TIMEOUT_MS = 5000
// A refresh still running after this is taken to have hung (a git or tmux
// that even a kill doesn't end, on a mount that stopped answering); the
// next one goes ahead and what the hung one finds later is dropped.
const REFRESH_STUCK_MS = 20000

function activeFolder({ s, io, polls }: Ctx): Promise<string> {
  const { dir, tabsSocket, tabsSession } = s.config
  return tabFolder({
    run: io.run,
    socket: tabsSocket,
    session: tabsSession,
    // tmux failing once keeps the folder shown, not the pane's start one,
    // which would refilter the list under an open edit.
    fallback: s.here.folder || dir,
    ok: () => polls.ok('folder'),
    failed: why => polls.failed('folder', 'active tab unreadable', why),
  })
}

// list-panes' lines as Panes. A window shows in several sessions (the
// hub's too). A workspace tab's own is its window's ghostty-<n>; a tab
// opened from the hub is only in hubtabs-<n> (ghostty-lib.sh hub_tabs), and
// marked hub. The last column is the server's start time.
export function parsePanes(out: string): Map<string, TabPane> {
  const map = new Map<string, TabPane>()
  for (const line of out.split('\n')) {
    const [pane, session = '', window = '', index = '', server = ''] = line.split('\t')
    const [, kind, n] = /^(ghostty|hubtabs)-(\d+)$/.exec(session) ?? []
    if (!pane || !kind || (kind === 'hubtabs' && map.has(pane))) continue
    map.set(pane, { session, window, index, win: Number(n), hub: kind === 'hubtabs', ...(server && { server }) })
  }
  return map
}

// No tab session running means no tabs; null when tmux can't say, which
// isn't the same as every tab being closed.
async function readPanes({ probeTabs, polls }: Ctx): Promise<Panes> {
  const args = ['list-panes', '-a', '-F', '#{pane_id}\t#{session_name}\t#{window_id}\t#{window_index}\t#{start_time}']
  const listed = await probeTabs(...args)
  if (!listed.ok && !NO_SERVER.test(listed.err)) {
    polls.failed('panes', 'tab session unreadable', { cmd: ['tmux', ...args], err: listed.err })
    return null
  }
  polls.ok('panes')
  return listed.ok ? parsePanes(listed.out) : new Map()
}

// The list as dominusd has it. Why it couldn't be read shows on the status
// row, logged once until it changes.
async function pull(c: Ctx): Promise<void> {
  const { s, io } = c
  const mine = ++c.pulls
  const r = await todosOverApi(io.api)
  if (mine < c.shown) return
  c.shown = mine
  if (r.isOk && r.data) {
    s.items = r.data
    s.loadError = ''
    return
  }
  if (s.loadError !== r.message) log.warn('todos unread', { err: r.message })
  s.loadError = r.message
}

async function refresh(c: Ctx): Promise<void> {
  const { s, io } = c
  // The list alongside tmux and git, and shown on its own while a refresh
  // is under way: a slow tmux or git mustn't hold back what the CLI and
  // agents write.
  // Drawn as soon as it's read: draw keeps the cursor on its todo (or the
  // next), which a key pressed while tmux or git answer would otherwise not
  // find, and act on the first.
  const read = pull(c).then(() => io.draw())
  const started = performance.now()
  if (c.refreshing && started - c.refreshing < REFRESH_STUCK_MS) return read
  if (c.refreshing) log.warn('refresh given up', { ms: Math.round(started - c.refreshing) })
  const mine = ++c.refreshRun
  c.refreshing = started
  // A later refresh took over from this one, which hung.
  const stale = (): boolean => mine !== c.refreshRun
  try {
    const folder = await activeFolder(c)
    if (stale()) return
    if (folder !== s.here.folder) {
      const place = await io.repoOf(folder)
      if (stale()) return
      s.here = { folder, ...place }
    }
    const panes = await readPanes(c)
    if (stale()) return
    s.panes = panes
    s.agents = io.agents()
    await read
  } finally {
    if (!stale()) {
      c.refreshing = 0
      if (log.enabled('debug')) log.debug('refresh done', { ms: Math.round(performance.now() - started), items: s.items.length })
      io.draw()
    }
  }
}

// ---- Changing the list ----

export type Attempt<T> = { value: T; error?: undefined } | { value?: undefined; error: unknown }

// What dominusd answered, then the list read again. A failure says why on
// the status row.
async function attempt<T>(c: Ctx, action: () => Promise<Result<T>>): Promise<Attempt<T>> {
  const r = await action()
  await pull(c)
  c.io.draw()
  if (r.isOk) return { value: r.data as T }
  log.warn('todo not saved', { err: r.message })
  c.io.say(r.message, 'bad')
  return { error: r.message }
}

const write = async <T>(c: Ctx, action: () => Promise<Result<T>>): Promise<T | undefined> => (await attempt(c, action)).value

async function setDone(c: Ctx, item: Item): Promise<void> {
  const { s, io } = c
  const next = ui.neighbour(selectable(s), item)
  const { value, error } = await attempt(c, () => changeOverApi(io.api, item.id, { done: item.done ? null : Date.now() }))
  // The store's error stays on the status row, and the cursor where it is.
  if (error) return
  if (!value) {
    io.say(t('todo.say.gone'), 'warn')
    return
  }
  log.info(item.done ? 'todo reopened' : 'todo done', { id: item.id })
  // Done leaves the list, so the cursor moves on instead of following it,
  // if it's still there: moved on meanwhile (j, j), it stays put.
  if (!item.done && !s.showDone && next && s.cursorId === item.id) s.cursorId = next.id
  io.say(t(item.done ? 'todo.say.reopened' : 'todo.say.done', { title: item.title }), item.done ? 'working' : 'ok')
}

async function setCategory(c: Ctx, item: Item): Promise<void> {
  const cat = ui.nextCategory(item.cat)
  if (await write(c, () => changeOverApi(c.io.api, item.id, { cat }))) log.info('todo category changed', { id: item.id, cat })
}

async function setType(c: Ctx, item: Item): Promise<void> {
  const type = ui.nextType(item.type)
  if (await write(c, () => changeOverApi(c.io.api, item.id, { type }))) log.info('todo type changed', { id: item.id, type })
}

async function save(c: Ctx, { id, fields }: ui.EditSave): Promise<Attempt<Item | undefined>> {
  const result = await attempt(c, () => changeOverApi(c.io.api, id, fields))
  if (result.value) log.info('todo edited', { id, fields: Object.keys(fields) })
  return result
}

// A filing is dropped only while it's still one: a filer that filed it while
// the question was up has made it a todo, which stays. dominusd stops a
// dropped filing's filer. The value says whether it went.
async function erase(c: Ctx, item: Item): Promise<Attempt<boolean>> {
  const next = ui.neighbour(selectable(c.s), item)
  const result = await attempt(c, () => deleteOverApi(c.io.api, item.id, !!item.filing))
  if (!result.value) return result
  log.info(item.filing ? 'filing dropped' : 'todo deleted', { id: item.id })
  // The cursor moves on to the next item, as Done does, rather than back to
  // the top of the list; moved on meanwhile, it stays put.
  if (next && c.s.cursorId === item.id) {
    c.s.cursorId = next.id
    c.io.draw()
  }
  return result
}

// A new item goes in under the active tab's repo, but without its pane:
// you added it here, not from that tab. One that replaces a failed filing
// keeps that filing's repo, and replaces the todo the filer made of it if
// it filed it meanwhile; dominusd stops that filing's filer.
async function finishAdd(c: Ctx, { title, cat, note, replaces, images }: ui.ByHand): Promise<void> {
  const { s, io } = c
  const folder = s.here.folder || s.config.dir
  // A replaced filing's images were carried into the prompt, so those left
  // out here go.
  const kept = images?.length || replaces ? { images: images ?? [] } : {}
  const item = await write(c, () => addOverApi(io.api, { title, cat, note, folder, ...kept, ...(replaces ? { replaces } : {}) }))
  if (!item) return
  log.info('todo added', { id: item.id, repo: item.repo, cat: item.cat, replaces })
  s.cursorId = item.id
  io.say(t('todo.say.added', { repo: item.repo, title: item.title }), 'ok')
}

// ---- The filer ----

const tell = ({ io }: Ctx, r: Result): void => {
  if (r.message) io.say(r.message, noteOf(r).tone)
}

// dominusd starts the filer, which runs on its own: closing the pane doesn't
// stop it.
async function file(c: Ctx, text: string, images: readonly Image[] = []): Promise<void> {
  const folder = c.s.here.folder || c.s.config.dir
  tell(c, await fileOverApi(c.io.api, folder, text, images))
  void pull(c).then(() => c.io.draw())
}

// r on a failed filing; dominusd asks only once per filing.
async function retryFiling(c: Ctx, item: Item | undefined): Promise<void> {
  if (item) tell(c, await retryOverApi(c.io.api, item.id))
}

// ---- Images ----

// Ctrl+V in a prompt that takes an image: the clipboard's, saved, or why not.
function pasteImageInto(c: Ctx): void {
  const { s, io } = c
  if (!ui.takesImages(s.prompt)) return
  const r = io.pasteImage()
  if ('error' in r) {
    io.say(r.error, 'warn')
    return
  }
  ui.attachImage(s.prompt, r.image)
  io.draw()
}

// A paste that names image files only, into a prompt that takes them,
// attaches them; false for any other paste, which goes in as text.
function pasteFiles(c: Ctx, files: readonly string[]): boolean {
  const { s, io } = c
  if (!files.length || !ui.takesImages(s.prompt)) return false
  for (const r of io.attachFiles(files)) {
    if ('error' in r) io.say(r.error, 'warn')
    else ui.attachImage(s.prompt, r.image)
  }
  io.draw()
  return true
}

// Images no todo names, older than a day. Not while the store can't be
// read: every image would look unnamed.
function sweep({ s }: Ctx): void {
  if (s.loadError) return
  sweepImages(IMAGES_DIR, new Set(s.items.flatMap(i => imagesOf(i).map(image => image.path))), IMAGES_KEPT_MS)
}

// ---- Starting agents ----

// Typed into the tab's shell, so the shell stays when Claude exits. '', or
// tmux's error when it typed nothing.
async function typeLine({ tabs }: Ctx, pane: string, line: string): Promise<string> {
  const typed = await tabs('send-keys', '-t', pane, '-l', line)
  if (!typed.ok) return typed.err || t('todo.handOff.sendKeysFailed')
  const entered = await tabs('send-keys', '-t', pane, 'Enter')
  return entered.ok ? '' : entered.err || t('todo.handOff.sendKeysFailed')
}

async function handoffAt({ s, io }: Ctx): Promise<Here> {
  const at = await handoffHere(s.here, chosenFolderSetting(io.settings()))
  log.debug('hand-off place', { folder: at.folder, repo: at.repo, default: at !== s.here })
  return at
}

export type { HandoffHow } from '../../services/todos/work.ts'

// dominusd starts one agent after another, in the order they were marked.
// Each id is in s.handingOff until dominusd has answered, and one already
// there is left to the hand-off that has it, so a second w can't start a
// second agent on it. A todo whose agent started loses its mark.
async function handOff(c: Ctx, ids: readonly string[], at: Here, how: HandoffHow): Promise<void> {
  const { s, io } = c
  const there = new Set(s.items.map(i => i.id))
  const gone = ids.filter(id => !there.has(id))
  if (gone.length) log.info('hand-off skips todos gone', { ids: gone })
  const todo = ids.filter(id => there.has(id) && !s.handingOff.has(id))
  if (!todo.length && gone.length === ids.length) return io.say(t('todo.say.gone'), 'warn')
  if (!todo.length) return io.say(t('todo.handOff.starting', { n: s.handingOff.size }), 'warn')
  for (const id of todo) s.handingOff.add(id)
  io.say(t('todo.handOff.starting', { n: todo.length }), 'warn')
  log.info('hand-off started', { ids: todo, worktree: how.worktree, model: how.model })
  const since = Date.now()
  try {
    tell(c, await handOffOverApi(io.api, todo, at.folder, how))
  } finally {
    for (const id of todo) s.handingOff.delete(id)
  }
  await pull(c)
  for (const id of todo) if ((s.items.find(i => i.id === id)?.handoff?.at ?? 0) >= since) s.marked.delete(id)
  void refresh(c)
}

// ---- Going to an item's agent or tab ----

// The popup closes once it has taken you somewhere; the pane stays.
const leave = ({ s, io }: Ctx): void => (s.config.popup ? io.quit() : io.draw())

// The workspace's tab pane in this window's layout session.
const tabsPaneOf = async ({ s, outer }: Ctx): Promise<string> => (await outer('show', '-t', `layout-${s.config.win}`, '-v', '@tabs')).out.trim()

// The agent opened in the hub beside its list, as the tray's Go does: a tab
// agent through a session of its own, so the workspace stays on its tab, a
// background one with claude attach.
async function goToAgent(c: Ctx, item: Item, agent: Agent): Promise<void> {
  const { win } = c.s.config
  const went = await c.io.openInHub(agent, win ? `layout-${win}` : '')
  if (!went.ok) {
    log.warn('agent not opened in the hub', { id: item.id, err: went.message })
    return c.io.say(went.message, 'bad')
  }
  log.info('went to agent', { id: item.id, agent: agent.id })
  leave(c)
}

// The hub opens its tabs itself, beside its board, so this only shows the
// hub and says where to find the tab.
async function goToHubTab(c: Ctx, at: TabPane): Promise<void> {
  const { win, popup } = c.s.config
  const here = at.win === win
  if (here && win) await c.outer('select-window', '-t', `layout-${win}:hub`)
  if (popup && here) return c.io.quit()
  c.io.say(here ? t('todo.go.hubTab') : t('todo.go.hubTabElsewhere', { win: at.win }))
}

async function goToTab(c: Ctx, item: Item, pane: string, at: TabPane): Promise<void> {
  const { win } = c.s.config
  await c.tabs('select-window', '-t', `${at.session}:${at.window}`)
  await c.tabs('select-pane', '-t', pane)
  log.info('went to tab', { id: item.id, pane })
  if (at.win !== win && win) return c.io.say(t('todo.go.switched', { n: at.index, win: at.win }))
  if (win) {
    const tabsPane = await tabsPaneOf(c)
    await c.outer('select-window', '-t', `layout-${win}:work`)
    if (tabsPane) await c.outer('select-pane', '-t', tabsPane)
  }
  leave(c)
}

function offerReopen(c: Ctx, item: Item) {
  const { io } = c
  if (!c.s.config.win) return io.say(t('todo.go.noLayout'), 'bad')
  const folder = ui.reopenDir(item, io.exists)
  if (!folder) return io.say(t('todo.go.closedAndGone', { repo: item.repo }), 'warn')
  const ask = t(item.session ? 'todo.confirm.reopenResume' : 'todo.confirm.reopen', { folder: basename(folder) })
  io.confirm(ask, () => void c.work.track(reopen(c, item, folder)), '\r', [
    ['↵', t('hints.open')],
    [t('todo.confirm.otherKeys'), t('hints.cancel')],
  ])
}

async function goTo(c: Ctx, item: Item): Promise<void> {
  const { s, io } = c
  s.panes = await readPanes(c)
  s.agents = io.agents()
  // A prompt opened while tmux answered has the keys now; going anywhere,
  // or asking to reopen, would take them from it.
  if (s.prompt) return log.debug('go dropped for an open prompt', { id: item.id })
  const agent = tabs.hubAgent(item, s.agents, tabs.serverOf(s.panes))
  if (agent) return goToAgent(c, item, agent)
  const agentTab = tabs.agentPane(item, s.panes)
  const pane = agentTab || item.pane
  if (!pane) return io.say(tabs.noTabText(item))
  // Unread, an open tab would look closed and be offered for reopening.
  if (!s.panes) return io.say(t('todo.go.tabsUnread'), 'bad')
  const at = agentTab ? s.panes.get(agentTab) : tabs.paneAt(s.panes, pane, item.paneServer)
  if (at?.hub) return goToHubTab(c, at)
  if (at) return goToTab(c, item, pane, at)
  offerReopen(c, item)
}

async function reopen(c: Ctx, item: Item, folder: string): Promise<void> {
  const { s, io } = c
  const { win, popup } = s.config
  const claude = c.io.claude()
  const made = await c.tabs('new-window', '-t', `ghostty-${win}:`, '-c', folder, '-P', '-F', '#{pane_id}')
  if (!made.ok) return io.say(t('todo.go.noTab', { err: made.err }), 'bad')
  const pane = made.out.trim()
  const typed = await typeLine(c, pane, ui.reopenLine(claude, item.session))
  if (typed) {
    log.warn('claude not started', { id: item.id, pane, err: typed })
    return io.say(t('todo.go.noClaude', { err: typed }), 'bad')
  }
  // Its server replaces the old pane's, which may have been another's.
  await write(c, () => changeOverApi(c.io.api, item.id, { pane, paneServer: tabs.serverOf(s.panes) }))
  log.info('tab reopened', { id: item.id, pane, path: folder })
  const tabsPane = await tabsPaneOf(c)
  if (tabsPane) await c.outer('select-pane', '-t', tabsPane)
  await c.outer('select-window', '-t', `layout-${win}:work`)
  if (popup) return io.quit()
  void refresh(c)
}

export function todoEffects(s: State, io: Io) {
  const polls = failing(log)
  // Every tmux call but the polls is something you asked for, so a failure
  // is logged at warn; a poll's goes through polls. The window's own server
  // is the layout's, which outer names.
  const tmux = tmuxOf({ log, run: (cmd, o) => io.run(cmd, { timeout: TMUX_TIMEOUT_MS, ...o }), socket: s.config.tabsSocket, layoutSocket: LAYOUT_SOCKET })
  const c: Ctx = {
    s,
    io,
    tabs: tmux.tabs,
    outer: tmux.layout,
    probeTabs: tmux.probeTabs,
    polls,
    refreshing: 0,
    refreshRun: 0,
    pulls: 0,
    shown: 0,
    work: workSet(),
  }
  return {
    pull: () => pull(c),
    refresh: () => refresh(c),
    readPanes: () => readPanes(c),
    // Changes sent to dominusd are work too: Esc straight after Space must
    // not drop the write on the way.
    setDone: (item: Item) => c.work.track(setDone(c, item)),
    setCategory: (item: Item) => c.work.track(setCategory(c, item)),
    setType: (item: Item) => c.work.track(setType(c, item)),
    save: (edit: ui.EditSave) => c.work.track(save(c, edit)),
    erase: (item: Item) => c.work.track(erase(c, item)),
    finishAdd: (add: ui.ByHand) => c.work.track(finishAdd(c, add)),
    file: (text: string, images?: readonly Image[]) => c.work.track(file(c, text, images)),
    pasteImage: () => pasteImageInto(c),
    pasteFiles: (files: readonly string[]) => pasteFiles(c, files),
    sweepImages: () => sweep(c),
    retryFiling: (item: Item | undefined) => c.work.track(retryFiling(c, item)),
    handoffAt: () => handoffAt(c),
    handOff: (ids: readonly string[], at: Here, how: HandoffHow) => c.work.track(handOff(c, ids, at, how)),
    goTo: (item: Item) => goTo(c, item),
    reopen: (item: Item, folder: string) => c.work.track(reopen(c, item, folder)),
    busy: c.work.busy,
    settled: c.work.settled,
  }
}
