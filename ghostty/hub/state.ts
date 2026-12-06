// The hub's state and what each key, click and new snapshot from dominusd does to it.
// Nothing here touches the terminal, tmux or a file: what a key does to the
// world goes through `fx`, which hub.ts wires to actions.ts and peek.ts and
// a test fakes (state.test.ts). What the state reads of the world (the
// screen's width, the open session, settings) comes in as a Place, read
// afresh by the caller each time.

import type { Agent } from '../agents/classify.ts'
import { permissionTool, unseenCommand } from '../agents/permission.ts'
import { answerRefused } from '../services/agents.ts'
import { clean, oneLine } from '../core/plain.ts'
import { t } from '../core/text.ts'
import { pasteField } from '../tui/line.ts'
import { lanes, monitorsOf } from '../agents/board.ts'
import type { Actions, Asked } from './actions.ts'
import {
  type Focus,
  LANES,
  type ListItem,
  type Monitored,
  type Pickable,
  STRIP,
  type Selected,
  filledOf,
  listItems,
  listMode,
  nextAfter,
  nextLane,
  pickable,
  selector,
  shownLanes,
  step,
  stepList,
  tabFocus,
  visible,
  where,
} from './board.ts'
import { type Action, answerConfirm, filterKey, hitAt, keyAction, mouseAction, splashAction } from './keys.ts'
import type { HubLog, Peek, PeekController } from './peek.ts'
import { type ClickActs, type Hit, type HubFrame, type Note, type Scroll, fitsFooter, quiet } from './view.ts'
import type { Mouse } from '../tui/input.ts'

export type HubState = {
  // From dominusd, unfiltered.
  agents: Agent[]
  focus: Focus
  selected: Selected
  scroll: Scroll
  filter: string
  filtering: boolean
  // The filter's caret, as tui/line.ts keeps it; none is the end.
  filterAt: number | undefined
  // The id selected in the list beside an open session.
  listSel: string | null
  // A question waiting in the footer for its key again.
  confirm: Asked | null
  note: Note | null
  // The last frame's clickable regions.
  hits: Hit[]
  // An agent the tray asked for that this hub's state didn't have yet: one
  // just restarted has no state, and a new agent may be in the next one.
  wanted: string | null
  // When a new snapshot put another permission prompt under the cursor
  // (the card read was answered elsewhere and the next took its place),
  // 0 for none: a and d pressed just after don't answer it unseen.
  promptMoved: number
  // When the agent under the cursor last changed by itself (takeAgents).
  selMoved: number
  // The agent x was last pressed on: its leaving is the hub's own doing.
  closing: string | null
}

export const initialState = (): HubState => ({
  agents: [],
  focus: 0,
  selected: { needs: null, working: null, done: null, idle: null, monitors: null },
  scroll: { needs: 0, working: 0, done: 0, idle: 0, list: 0 },
  filter: '',
  filtering: false,
  filterAt: undefined,
  listSel: null,
  confirm: null,
  note: null,
  hits: [],
  wanted: null,
  promptMoved: 0,
  selMoved: 0,
  closing: null,
})

// What the state reads of the world. `idleLane` and `boardCols` are
// Settings' hub.idleLane and hub.boardCols.
export type Place = { win: number; cols: number; peek: Peek | null; idleLane: boolean; boardCols: number }

// What the keys do to the world. `background` runs an action that may
// return a promise, so its rejection is logged rather than crashing the hub.
// `place` reads the Place afresh, for what runs once a question is answered,
// seconds after the key: the session open then may not be the one open at
// the key.
export type HubEffects = {
  place: () => Place
  act: Pick<Actions, 'answer' | 'closeAgent' | 'restart' | 'restartAll' | 'stopMonitor' | 'dontAsk' | 'newAgent'>
  peek: Pick<PeekController, 'openSession' | 'preview' | 'goToTab' | 'closePeek' | 'opensHere' | 'showInstead'>
  markReviewed: (id: string) => void
  workspace: () => unknown
  background: (action: string, run: () => unknown) => void
  // A footer note of the state's own.
  tell: (text: string) => void
  now: () => number
  log: Pick<HubLog, 'info' | 'warn'>
}

// ------------------------------------------------------------ what's shown

export const shownAgents = (s: HubState): Agent[] => visible(s.agents, s.filter)
const boardOf = (s: HubState) => lanes(shownAgents(s))
const stripOf = (s: HubState) => monitorsOf(shownAgents(s))
export const lanesShown = (p: Place) => shownLanes(p.idleLane)
export const inList = (p: Place): boolean => listMode(p.peek, p.cols, p.boardCols)
const itemsOf = (s: HubState, p: Place): ListItem[] => listItems(boardOf(s), stripOf(s), lanesShown(p), p.peek?.id)
const current = (s: HubState) => selector(s.selected, boardOf(s), stripOf(s))
const listPicked = (s: HubState, p: Place): Pickable | undefined => pickable(itemsOf(s, p)).find(x => x.id === s.listSel)
const filled = (s: HubState, p: Place) => filledOf(boardOf(s), stripOf(s), lanesShown(p))

function focusedMonitor(s: HubState, p: Place): Monitored | null {
  if (inList(p)) return listPicked(s, p)?.monitor ?? null
  return s.focus === STRIP ? current(s).monitor().item : null
}

export function focusedAgent(s: HubState, p: Place): Agent | null {
  if (inList(p)) return listPicked(s, p)?.agent ?? null
  if (s.focus === STRIP) return current(s).monitor().item?.agent ?? null
  return current(s).lane(LANES[s.focus]).item
}

// The board's gear screen, with nothing to show in its lanes (view.ts quiet).
const splashShown = (s: HubState, p: Place): boolean => !inList(p) && quiet({ agents: shownAgents(s), filter: s.filter }, lanesShown(p))

// The selection and scroll as drawing left them.
export function applyFrame(s: HubState, f: HubFrame): void {
  s.focus = f.focus
  s.listSel = f.listSel
  Object.assign(s.selected, f.selected)
  Object.assign(s.scroll, f.scroll)
  s.hits = f.hits
}

function clearFilter(s: HubState): void {
  s.filter = ''
  s.filtering = false
  s.filterAt = undefined
}

// A key that opens something over the hub drops whatever the footer was
// asking or typing.
export function interrupt(s: HubState): void {
  s.confirm = null
  s.filtering = false
}

// ------------------------------------------------------------ moving

// A click on the board only selects; Enter opens the session.
export function pick(s: HubState, lane: Focus, id: string): void {
  s.focus = lane
  if (lane !== STRIP) s.selected[LANES[lane]] = id
}

export function pickMonitor(s: HubState, key: string): void {
  s.focus = STRIP
  s.selected.monitors = key
}

function moveIn(s: HubState, n: number, p: Place, fx: Pick<HubEffects, 'peek'>): void {
  if (inList(p)) {
    s.listSel = stepList(itemsOf(s, p), s.listSel, n)
    // The session beside the list follows the selection.
    fx.peek.preview()
    return
  }
  if (s.focus === STRIP) {
    const { list, i } = current(s).monitor()
    const next = step(list, i, n)
    if (next) s.selected.monitors = next.key
    return
  }
  const name = LANES[s.focus]
  const { list, i } = current(s).lane(name)
  const next = step(list, i, n)
  if (next) s.selected[name] = next.id
}

const moveLane = (s: HubState, n: number, p: Place) => {
  s.focus = nextLane(s.focus, n, filled(s, p))
}

// ------------------------------------------------------------ closing

// x on a monitor stops it, on an agent closes it; either may ask first, and
// the question waits in the footer for the next key: `key` once more is yes.
function close(s: HubState, key: string, p: Place, fx: HubEffects): void {
  if (moved(s, fx)) return
  const m = focusedMonitor(s, p)
  const a = m ? null : focusedAgent(s, p)
  // Marked only once the close goes ahead (closeAgent runs `before` then): a
  // close refused, or a question dropped, leaves the agent's leaving its own.
  const before = () => {
    if (!a) return
    s.closing = a.id
    return showNext(s, a, fx.place(), fx)
  }
  const question = m ? fx.act.stopMonitor(m) : fx.act.closeAgent(a, a && where(a, p.win), before)
  if (question) s.confirm = { ...question, key }
}

// Closing the agent open beside the list would take its session with it and
// bring the board back, so the next agent in the list (the first, after the
// last) takes its place first. With none to show, the board comes back.
async function showNext(s: HubState, a: Agent, p: Place, fx: Pick<HubEffects, 'peek' | 'log'>): Promise<void> {
  if (p.peek?.id !== a.id || !inList(p)) return
  const next = nextAfter(itemsOf(s, p), a.id, x => fx.peek.opensHere(x))
  fx.log.info('session moved on', { id: a.id, next: next?.agent.id ?? null })
  if (!next) return
  s.listSel = next.id
  await fx.peek.showInstead(next.agent)
}

// ------------------------------------------------------------ answering

// A prompt that took the cursor this recently can't have been read: the key
// was meant for the one before it.
export const PROMPT_LOOK_MS = 1500

// What a and d would answer: the agent and the prompt it shows.
const promptOf = (a: Agent | null): string | null => (a?.need === 'permission' ? `${a.id}\0${a.cmd}\0${a.since}` : null)

function answerSeen(s: HubState, a: Agent | null, allow: boolean, p: Place, fx: HubEffects): unknown {
  if (s.promptMoved && fx.now() - s.promptMoved < PROMPT_LOOK_MS) {
    s.promptMoved = 0
    s.selMoved = 0
    fx.tell(t('hub.notes.promptMoved'))
    return
  }
  if (moved(s, fx)) return
  if (allow && a?.need === 'permission') {
    // One these keys can't allow (a background session, a command a card
    // shows only part of) is refused at once, by the answer itself.
    if (answerRefused(a) || unseenCommand(a.cmd)) return fx.act.answer(a, true)
    const asked = { text: t('hub.notes.allowWhole', { title: a.title, cmd: permissionTool(a.cmd) }), yes: () => fx.act.answer(a, true), key: 'a' }
    if (!fitsFooter(asked, p.cols)) {
      fx.tell(t('hub.notes.tooLong', { title: a.title }))
      return
    }
    s.confirm = asked
    return
  }
  return fx.act.answer(a, allow)
}

// Whether the selection just moved by itself, under a key meant for the one
// before: said, and the key not taken.
function moved(s: HubState, fx: HubEffects): boolean {
  if (!s.selMoved || fx.now() - s.selMoved >= PROMPT_LOOK_MS) return false
  s.selMoved = 0
  fx.tell(t('hub.notes.selectionMoved'))
  return true
}

// ------------------------------------------------------------ keys

function actionsOf(s: HubState, p: Place, fx: HubEffects): Record<Action, (key: string) => unknown> {
  const focused = () => focusedAgent(s, p)
  return {
    laneLeft: () => moveLane(s, -1, p),
    laneRight: () => moveLane(s, 1, p),
    down: () => moveIn(s, 1, p, fx),
    up: () => moveIn(s, -1, p, fx),
    tab: () => {
      s.focus = tabFocus(s.focus, filled(s, p))
    },
    open: () => fx.peek.openSession(focused()),
    allow: () => answerSeen(s, focused(), true, p, fx),
    deny: () => answerSeen(s, focused(), false, p, fx),
    reviewed: () => {
      if (moved(s, fx)) return
      const a = focused()
      if (a?.state === 'done') fx.markReviewed(a.id)
    },
    reviewAll: () => {
      for (const a of boardOf(s).done) fx.markReviewed(a.id)
    },
    goToTab: () => fx.peek.goToTab(focused()),
    close: key => close(s, key, p, fx),
    restart: () => {
      if (moved(s, fx)) return
      return fx.act.restart(focused())
    },
    restartAll: key => {
      const question = fx.act.restartAll()
      if (question) s.confirm = { ...question, key }
    },
    new: () => fx.act.newAgent(),
    filter: () => {
      s.filtering = true
      s.filter = ''
      s.filterAt = undefined
    },
    back: () => (p.peek ? fx.peek.closePeek() : fx.workspace()),
    workspace: () => fx.workspace(),
  }
}

export function onPaste(s: HubState, text: string): void {
  if (!s.filtering || s.confirm) return
  const state = { filter: s.filter, ...(s.filterAt === undefined ? {} : { at: s.filterAt }) }
  pasteField(state, 'filter', oneLine(clean(text)))
  s.filter = state.filter
  s.filterAt = state.at
}

export function onKey(s: HubState, key: string, p: Place, fx: HubEffects): void {
  if (s.confirm) {
    const asked = s.confirm
    s.confirm = null
    const r = answerConfirm(asked, key)
    const { remember } = r
    if (remember) fx.background('choice remembered', () => fx.act.dontAsk(remember))
    if (r.yes) fx.background('question answered', () => asked.yes())
    return
  }
  if (s.filtering) {
    const f = filterKey(s.filter, key, s.filterAt)
    s.filter = f.filter
    s.filtering = f.filtering
    s.filterAt = f.at
    return
  }
  const action = splashShown(s, p) ? splashAction(key) : keyAction(key)
  if (action) fx.background(action, () => actionsOf(s, p, fx)[action](key))
}

export function onMouse(s: HubState, m: Mouse, p: Place, fx: HubEffects): void {
  const act = mouseAction(m)
  // A click or a wheel step can move the selection: the footer's question
  // was about the old one, and the next key must not answer it for the new.
  if (act) s.confirm = null
  if (act?.wheel) {
    // The sidebar list scrolls from the keyboard only: a wheel there skipped
    // past headers it couldn't come back to.
    if (inList(p)) return
    const h = hitAt(s.hits, m.x, m.y, true)
    if (h?.wheel !== undefined) s.focus = h.wheel
    moveIn(s, act.wheel, p, fx)
    return
  }
  if (act?.click) {
    const h = hitAt(s.hits, m.x, m.y)
    if (h) fx.background('click', () => h.act())
  }
}

// What a click in the last frame does.
export function clicks(s: HubState, fx: HubEffects): ClickActs {
  return {
    newAgent: () => fx.act.newAgent(),
    pick: (lane, id) => pick(s, lane, id),
    pickMonitor: key => pickMonitor(s, key),
    closePeek: () => fx.peek.closePeek(),
    openItem: it => {
      interrupt(s)
      s.listSel = it.id
      return fx.peek.openSession(it.agent)
    },
  }
}

// ------------------------------------------------------------ opening by id

// Opens the agent with this id, when the hub has it. A filter that hides it
// is cleared: the list beside it would otherwise leave it out and select
// another, which Enter and Ctrl+X would then act on.
function openById(s: HubState, id: string, fx: HubEffects): boolean {
  const a = s.agents.find(x => x.id === id)
  if (!a) return false
  if (!shownAgents(s).includes(a)) clearFilter(s)
  fx.background('open requested', () => fx.peek.openSession(a))
  return true
}

// The tray asked for `id`: opened now, or once a state has it.
export function requestOpen(s: HubState, id: string, fx: HubEffects): void {
  if (!id) return
  // It moves the selection, so a question about the old one goes.
  s.confirm = null
  if (!openById(s, id, fx)) s.wanted = id
}

// A new list from dominusd; the agent asked for before it came is looked for
// in it, once.
export function takeAgents(s: HubState, agents: Agent[], fx: HubEffects): void {
  const p = fx.place()
  const before = focusedAgent(s, p)
  const was = promptOf(before)
  s.agents = agents
  const now = focusedAgent(s, p)
  const is = promptOf(now)
  // One that left (its session ended, its lane emptied) leaves the next
  // frame to put the cursor on another: a, d, x and ctrl+x wait for it to be
  // seen, as for a prompt that moved (which says so itself).
  if (is && is !== was) s.promptMoved = fx.now()
  else if (before && now?.id !== before.id && before.id !== s.closing) s.selMoved = fx.now()
  if (before && now?.id !== before.id && before.id === s.closing) s.closing = null
  if (!s.wanted) return
  const id = s.wanted
  s.wanted = null
  if (!openById(s, id, fx)) fx.log.warn('agent to open not found', { id })
}
