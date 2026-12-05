// node --test ghostty/hub/state.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Agent, Monitor } from '../agents/classify.ts'
import type { Question } from './actions.ts'
import { STRIP } from './board.ts'
import type { Peek } from './peek.ts'
import { type HubEffects, PROMPT_LOOK_MS, type Place, focusedAgent, initialState, onKey, onMouse, onPaste, requestOpen, takeAgents } from './state.ts'

const agent = (id: string, extra: object = {}) =>
  ({ id, title: id, repo: 'dotfiles', cmd: 'Thinking…', state: 'working', since: 0, stateSince: 0, monitors: [], kind: 'tab', pane: null, ...extra }) as unknown as Agent
const monitor = (key: string) => ({ key, task: key, description: `watch ${key}`, state: 'watching', kind: 'logs', startedAt: 0 }) as unknown as Monitor

// A board place: wide enough for lanes, no session open.
const BOARD: Place = { win: 1, cols: 200, peek: null, idleLane: true, boardCols: 96 }

// The world, recorded: every action the state asks for, and the promises
// background was handed, so a test can await them.
const clock = { now: 1_000_000 }

function world(question: Question | null = null, place: () => Place = () => BOARD) {
  const calls: unknown[][] = []
  const ran: Promise<unknown>[] = []
  const rec =
    (name: string, answer?: unknown) =>
    (...args: unknown[]) => {
      calls.push([name, ...args])
      return answer
    }
  const fx: HubEffects = {
    place,
    act: {
      answer: async (a, allow) => void calls.push(['answer', a?.id, allow]),
      closeAgent: (a, place) => (calls.push(['closeAgent', a?.id, place]), question),
      restart: async a => void calls.push(['restart', a?.id]),
      restartAll: rec('restartAll', question) as () => Question | null,
      stopMonitor: m => (calls.push(['stopMonitor', m.key]), question),
      dontAsk: async key => void calls.push(['dontAsk', key]),
      newAgent: async () => void calls.push(['newAgent']),
    },
    peek: {
      openSession: async a => void calls.push(['openSession', a?.id]),
      preview: () => void calls.push(['preview']),
      goToTab: async a => void calls.push(['goToTab', a?.id]),
      closePeek: async () => void calls.push(['closePeek']),
      opensHere: () => true,
      showInstead: async a => void calls.push(['showInstead', a.id]),
    },
    markReviewed: id => void calls.push(['reviewed', id]),
    workspace: () => calls.push(['workspace']),
    background: (action, run) => {
      ran.push(Promise.resolve(run()).catch(err => calls.push(['failed', action, String(err)])))
    },
    tell: text => void calls.push(['tell', text]),
    now: () => clock.now,
    log: { info: rec('info'), warn: rec('warn') },
  }
  return { fx, calls, settled: () => Promise.all(ran) }
}

test('j and k move the selection in the focused lane, l skips an empty lane to the next with cards', () => {
  const s = initialState()
  s.agents = [agent('w1'), agent('w2'), agent('d1', { state: 'done' })]
  const { fx } = world()
  s.focus = 1
  onKey(s, 'j', BOARD, fx)
  assert.equal(focusedAgent(s, BOARD)?.id, 'w2')
  onKey(s, 'k', BOARD, fx)
  assert.equal(focusedAgent(s, BOARD)?.id, 'w1')
  onKey(s, 'l', BOARD, fx)
  assert.equal(s.focus, 2)
  assert.equal(focusedAgent(s, BOARD)?.id, 'd1')
  // Idle is empty and the strip has no monitors: back round to Working.
  onKey(s, 'l', BOARD, fx)
  assert.equal(s.focus, 1)
})

test('beside an open session, j steps the list and the session follows', () => {
  const s = initialState()
  s.agents = [agent('n1', { state: 'needs' }), agent('w1')]
  const { fx, calls } = world()
  const beside: Place = { ...BOARD, peek: { pane: '%5', id: 'n1', window: null } as Peek }
  s.listSel = 'n1'
  onKey(s, 'j', beside, fx)
  assert.equal(s.listSel, 'w1')
  assert.deepEqual(calls, [['preview']])
})

test('x asks first; x again says yes, another key no, and a turns the question off', async () => {
  let closed = 0
  const question: Question = { text: 'Close tab 1 (d1)?', yes: () => closed++, skip: 'hub.askStopMonitor' }
  const s = initialState()
  s.agents = [agent('d1', { state: 'done', pane: { tab: 1, win: 1 } })]
  s.focus = 2
  const w = world(question)
  onKey(s, 'x', BOARD, w.fx)
  assert.equal(s.confirm?.key, 'x')
  assert.deepEqual(w.calls[0], ['closeAgent', 'd1', 'tab 1'])
  onKey(s, 'x', BOARD, w.fx)
  await w.settled()
  assert.equal(closed, 1)
  assert.equal(s.confirm, null)
  onKey(s, 'x', BOARD, w.fx)
  onKey(s, 'j', BOARD, w.fx)
  await w.settled()
  assert.equal(closed, 1, 'another key is no')
  onKey(s, 'x', BOARD, w.fx)
  onKey(s, 'a', BOARD, w.fx)
  await w.settled()
  assert.equal(closed, 2)
  assert.deepEqual(w.calls.at(-1), ['dontAsk', 'hub.askStopMonitor'])
})

// The answer comes seconds after the x: what's open beside the list then is
// what counts, not what was open at the key.
test('closing an agent moves the session on by what is open when the answer comes', async () => {
  const s = initialState()
  s.agents = [agent('n1', { state: 'needs', pane: { tab: 1, win: 1 } }), agent('w1')]
  const beside: Place = { ...BOARD, peek: { pane: '%5', id: 'n1', window: null } as Peek }
  let now = beside
  const w = world(null, () => now)
  let yes: () => unknown = () => {}
  w.fx.act.closeAgent = (_a, _place, before) => {
    yes = () => before?.()
    return { text: 'Close tab 1 (n1)?', yes: () => yes() }
  }
  s.listSel = 'n1'
  onKey(s, 'x', beside, w.fx)
  // The session was closed by hand before the answer.
  now = BOARD
  onKey(s, 'x', beside, w.fx)
  await w.settled()
  assert.ok(!w.calls.some(c => c[0] === 'showInstead'), 'nothing to move on from')
  // Asked on the board, answered with n1 open beside the list.
  s.listSel = 'n1'
  onKey(s, 'x', { ...BOARD, cols: 200 }, w.fx)
  now = beside
  onKey(s, 'x', BOARD, w.fx)
  await w.settled()
  assert.deepEqual(w.calls.at(-1), ['showInstead', 'w1'])
})

test('x on the monitors strip stops the selected monitor', () => {
  const s = initialState()
  s.agents = [agent('w1', { monitor: true, monitors: [monitor('m1')] })]
  s.focus = STRIP
  const w = world()
  onKey(s, 'x', BOARD, w.fx)
  assert.deepEqual(w.calls, [['stopMonitor', 'm1']])
})

test('/ starts a filter, its keys type into it, and Enter keeps it', () => {
  const s = initialState()
  const { fx } = world()
  onKey(s, '/', BOARD, fx)
  assert.equal(s.filtering, true)
  for (const k of ['f', 'i', 'x']) onKey(s, k, BOARD, fx)
  onKey(s, '\r', BOARD, fx)
  assert.deepEqual([s.filter, s.filtering], ['fix', false])
})

test('an action that fails is handed to background, which logs it, and the next key still works', async () => {
  const s = initialState()
  s.agents = [agent('w1')]
  s.focus = 1
  const w = world()
  w.fx.peek.openSession = async () => {
    throw new Error('tmux gone')
  }
  onKey(s, '\r', BOARD, w.fx)
  await w.settled()
  assert.deepEqual(w.calls.at(-1), ['failed', 'open', 'Error: tmux gone'])
  onKey(s, 'n', BOARD, w.fx)
  await w.settled()
  assert.deepEqual(w.calls.at(-1), ['newAgent'])
})

test('a request for an agent the hub has opens it, clearing a filter that hides it; one it lacks waits for the next state', async () => {
  const s = initialState()
  s.agents = [agent('a1'), agent('b2')]
  s.filter = 'b2'
  const w = world()
  requestOpen(s, 'a1', w.fx)
  await w.settled()
  assert.equal(s.filter, '')
  assert.deepEqual(w.calls, [['openSession', 'a1']])
  requestOpen(s, 'new1', w.fx)
  assert.equal(s.wanted, 'new1')
  takeAgents(s, [...s.agents, agent('new1')], w.fx)
  await w.settled()
  assert.deepEqual(w.calls.at(-1), ['openSession', 'new1'])
  assert.equal(s.wanted, null)
  requestOpen(s, 'gone', w.fx)
  takeAgents(s, s.agents, w.fx)
  assert.deepEqual(w.calls.at(-1), ['warn', 'agent to open not found', { id: 'gone' }])
})

test('a asks only when it could allow, and only what the footer shows whole', async () => {
  const ask = (cmd: string, pane: object | null = { pane: '%1', tab: 1, win: 1 }) => agent('p1', { state: 'needs', need: 'permission', cmd, since: 5, pane })
  const w = world()
  const at = (a: Agent, cols = 200) => {
    const s = initialState()
    s.agents = [a]
    s.focus = 0
    s.selected.needs = 'p1'
    // The list beside a session, as narrow as it is by default.
    s.listSel = 'p1'
    clock.now += PROMPT_LOOK_MS
    onKey(s, 'a', { ...BOARD, cols }, w.fx)
    return s
  }
  assert.equal(at(ask('Allow Bash(ls)?')).confirm?.text, 'Allow p1: Bash(ls)?', 'the tool call alone, once')
  for (const [a, why] of [[ask('Bash(ls)', null), 'background'], [ask('Bash(make ⏎+2)'), 'several lines'], [ask(`Bash(${'x'.repeat(30)}…)`), 'cut']] as const) {
    const s = at(a)
    await w.settled()
    assert.equal(s.confirm, null, why)
    assert.deepEqual(w.calls.at(-1), ['answer', 'p1', true], `${why}: the answer says why at once`)
  }
  const narrow = at(ask(`Bash(curl -fsSL https://example.com/${'a'.repeat(60)}/install.sh)`), 46)
  assert.equal(narrow.confirm, null, 'a word wider than the footer would be cut')
  await w.settled()
  assert.equal(w.calls.at(-1)?.[0], 'tell')
})

test('a paste goes in the open filter as one line, at the caret; with none open it does nothing', () => {
  const s = initialState()
  onPaste(s, 'ignored')
  assert.equal(s.filter, '')
  s.filtering = true
  s.filter = 'ab'
  s.filterAt = 1
  onPaste(s, 'x\ny\x1b[2J')
  assert.equal(s.filter, 'ax y [2Jb')
})

test('a or d just after a snapshot put another prompt under the cursor answers nothing, once', async () => {
  const ask = (id: string, cmd: string) => agent(id, { state: 'needs', need: 'permission', cmd, since: 5, pane: { pane: '%1', tab: 1, win: 1 } })
  const s = initialState()
  s.agents = [ask('p1', 'Bash(rm build)'), ask('p2', 'Bash(git push)')]
  s.focus = 0
  s.selected.needs = 'p1'
  const w = world()
  // p1 was answered in the tray: the next snapshot leaves p2 under the cursor.
  takeAgents(s, [ask('p2', 'Bash(git push)')], w.fx)
  onKey(s, 'a', BOARD, w.fx)
  await w.settled()
  assert.equal(w.calls.at(-1)?.[0], 'tell')
  onKey(s, 'a', BOARD, w.fx)
  assert.match(s.confirm?.text ?? '', /Bash\(git push\)\?$/, 'a shows the whole command first')
  onKey(s, 'a', BOARD, w.fx)
  await w.settled()
  assert.deepEqual(w.calls.at(-1), ['answer', 'p2', true])
  // A prompt that has been on screen a while answers at once.
  takeAgents(s, [ask('p2', 'Bash(git push --force)')], w.fx)
  clock.now += PROMPT_LOOK_MS
  onKey(s, 'd', BOARD, w.fx)
  await w.settled()
  assert.deepEqual(w.calls.at(-1), ['answer', 'p2', false])
})

test('x just after the agent under the cursor left closes nothing, once: the cursor moved on by itself', async () => {
  const question: Question = { text: 'Close tab 2 (d2)?', yes: () => {} }
  const s = initialState()
  const done = (id: string, tab: number) => agent(id, { state: 'done', pane: { tab, win: 1 } })
  s.agents = [done('d1', 1), done('d2', 2)]
  s.focus = 2
  s.selected.done = 'd1'
  const w = world(question)
  // d1's session ended: the next snapshot leaves d2 under the cursor.
  takeAgents(s, [done('d2', 2)], w.fx)
  onKey(s, 'x', BOARD, w.fx)
  await w.settled()
  assert.equal(w.calls.at(-1)?.[0], 'tell')
  assert.ok(!w.calls.some(c => c[0] === 'closeAgent'))
  // A close that goes ahead runs `before` (Settings ask nothing here).
  const asked = w.fx.act.closeAgent
  w.fx.act.closeAgent = (a, place, before) => {
    asked(a, place)
    void before?.()
    return null
  }
  onKey(s, 'x', BOARD, w.fx)
  assert.deepEqual(w.calls.at(-1), ['closeAgent', 'd2', 'tab 2'])
  // One you closed yourself leaving moves the cursor on with no wait.
  takeAgents(s, [done('d3', 3)], w.fx)
  onKey(s, 'x', BOARD, w.fx)
  assert.deepEqual(w.calls.at(-1), ['closeAgent', 'd3', 'tab 3'])
})

test('x on an agent whose close is refused leaves its leaving its own: the next x waits', () => {
  const s = initialState()
  const w = world(null)
  s.agents = [agent('w1', { state: 'done', pane: { tab: 1, win: 1 } }), agent('w2', { state: 'done', pane: { tab: 2, win: 1 } })]
  s.focus = 2
  s.selected.done = 'w1'
  // Refused (or its question dropped): `before` never runs.
  onKey(s, 'x', BOARD, w.fx)
  assert.equal(s.closing, null)
  takeAgents(s, [agent('w2', { state: 'done', pane: { tab: 2, win: 1 } })], w.fx)
  onKey(s, 'x', BOARD, w.fx)
  assert.notDeepEqual(w.calls.at(-1), ['closeAgent', 'w2', 'tab 2'], 'the cursor moved by itself: this x closes nothing')
})

test('a click, a wheel step or the tray opening an agent drops the question, so the next x asks again', async () => {
  let closed = 0
  const question: Question = { text: 'Close tab 1 (d1)?', yes: () => closed++ }
  const mouse = (button: number) => ({ x: 3, y: 3, button, up: false }) as Parameters<typeof onMouse>[1]
  const s = initialState()
  s.agents = [agent('d1', { state: 'done', pane: { tab: 1, win: 1 } }), agent('d2', { state: 'done', pane: { tab: 2, win: 1 } })]
  s.focus = 2
  s.hits = [{ x1: 1, x2: 10, y1: 1, y2: 10, act: () => {}, wheel: 2 }]
  const w = world(question)
  for (const open of [() => onMouse(s, mouse(0), BOARD, w.fx), () => onMouse(s, mouse(65), BOARD, w.fx), () => requestOpen(s, 'd2', w.fx)]) {
    onKey(s, 'x', BOARD, w.fx)
    assert.ok(s.confirm)
    open()
    assert.equal(s.confirm, null)
  }
  await w.settled()
  assert.equal(closed, 0)
})

test('the wheel over a lane focuses it and moves its selection; a click runs the hit under it', async () => {
  const s = initialState()
  s.agents = [agent('d1', { state: 'done' }), agent('d2', { state: 'done' })]
  let clicked = 0
  s.hits = [
    { x1: 1, x2: 10, y1: 1, y2: 10, act: () => clicked++, wheel: 2 },
  ]
  const w = world()
  onMouse(s, { x: 3, y: 3, button: 65, up: false } as Parameters<typeof onMouse>[1], BOARD, w.fx)
  assert.equal(s.focus, 2)
  assert.equal(focusedAgent(s, BOARD)?.id, 'd2')
  onMouse(s, { x: 3, y: 3, button: 0, up: false } as Parameters<typeof onMouse>[1], BOARD, w.fx)
  await w.settled()
  assert.equal(clicked, 1)
})
