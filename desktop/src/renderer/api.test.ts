import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { h, options, render } from 'preact'
import type { First as FirstOf, Reply, saveSettings as SaveSettings, useApi as UseApi, useLive as UseLive, useAges as UseAges } from './api.ts'

const TODOS = '/v1/todos'
const SETTINGS = '/v1/settings'

Object.assign(options, { requestAnimationFrame: (draw: () => void) => void setImmediate(draw) })
const calls: { path: string; answer: (body: unknown, status?: number) => Promise<void> }[] = []
let tell = (_: { type: string; data: unknown }): void => {}
const settle = (turns = 8): Promise<void> => new Promise(done => setTimeout(() => done(turns ? settle(turns - 1) : undefined), 0))
const dominus = {
  call: (_method: string, path: string) =>
    new Promise<Reply>(done => {
      calls.push({
        path,
        answer: async (body, status = 200) => {
          done({ status, type: 'application/json', body })
          await settle()
        },
      })
    }),
  onEvent: (cb: typeof tell) => {
    tell = cb
    return () => {}
  },
  state: { unread: () => {}, differed: () => {} },
}
const screen = Object.assign(new EventTarget(), { visibilityState: 'visible' })
const turn = (visibilityState: 'visible' | 'hidden') => {
  screen.visibilityState = visibilityState
  screen.dispatchEvent(new Event('visibilitychange'))
}
Object.assign(globalThis, { window: { dominus }, document: screen })
const { First, call, saveSettings, startLive, useAges, useApi, useLive }: { saveSettings: typeof SaveSettings; First: typeof FirstOf; call: (method: string, path: string) => Promise<Reply>; startLive: () => void; useApi: typeof UseApi; useLive: typeof UseLive; useAges: typeof UseAges } = await import('./api.ts')

const counts = { needs: 0, working: 0, done: 0, idle: 0, watching: 0, monitors: 0, proposals: 0, notes: 0 }
const state = { at: 1, agents: [], families: [], proposals: [], handed: [], notes: [], untrusted: [], stale: '', counts }
let seq = 0
let run = 'r1'
const connected = async () => {
  tell({ type: 'connection', data: { isUp: true } })
  tell({ type: 'snapshot', data: { ...state, run, seq } })
  await settle()
}
const changedState = async (rest: object, reads: string[] = []) => {
  seq++
  tell({ type: 'changes', data: { run, seq, lists: {}, rest, reads } })
  await settle()
}
const changed = (...reads: string[]) => changedState({}, reads)
startLive()
await connected()

type Drawn = { data: unknown; error: string | null; isLoading: boolean }
const shown: (() => void)[] = []
function drawAt(Page: () => null): () => void {
  const root = { nodeType: 1, childNodes: [], firstChild: null, namespaceURI: 'http://www.w3.org/1999/xhtml' } as object as Element
  render(h(Page, {}), root)
  const close = () => render(null, root)
  shown.push(close)
  return close
}
function open(path: string, first: FirstOf) {
  const drawn: Drawn[] = []
  let confirmed: () => Promise<unknown> = () => Promise.resolve(null)
  let heardAt = 0
  const Page = () => {
    const read = useApi<unknown>(path, [], first)
    ;({ confirmed, heardAt } = read)
    drawn.push({ data: read.data, error: read.error, isLoading: read.isLoading })
    return null
  }
  const close = drawAt(Page)
  return { drawn, close, confirmed: () => confirmed(), heardAt: () => heardAt }
}
const asked = (path: string) => calls.filter(c => c.path === path)
const lastAsk = (path: string) => asked(path).at(-1) ?? assert.fail(`${path} was not asked for`)
async function visited(path: string, body: unknown, first: FirstOf = First.Last) {
  const page = open(path, first)
  await settle()
  await lastAsk(path).answer(body)
  page.close()
  await settle()
}
afterEach(async () => {
  for (const close of shown.splice(0)) close()
  tell({ type: 'connection', data: { isUp: false } })
  await connected()
  calls.length = 0
})

test('a page opened again shows its last answer in the first frame, and isn’t drawn again when nothing changed', async () => {
  await visited(TODOS, { todos: ['one'] })
  const page = open(TODOS, First.Last)
  assert.deepEqual(page.drawn, [{ data: { todos: ['one'] }, error: null, isLoading: false }])
  await settle()
  assert.equal(asked(TODOS).length, 2, 'it is still read again behind it')
  const before = page.drawn.length
  await lastAsk(TODOS).answer({ todos: ['one'] })
  assert.equal(page.drawn.length, before)
  await changed(TODOS)
  await lastAsk(TODOS).answer({ todos: ['one', 'two'] })
  assert.deepEqual(page.drawn.at(-1), { data: { todos: ['one', 'two'] }, error: null, isLoading: false })
  assert.equal(page.drawn.some(d => d.isLoading), false)
})

test('an answer the backend said has changed is shown to look at, never to act on', async () => {
  await visited(TODOS, { todos: ['one'] })
  assert.deepEqual(open(TODOS, First.Current).drawn[0]?.data, { todos: ['one'] })
  await changed(TODOS)
  assert.equal(open(TODOS, First.Current).drawn[0]?.data, null)
  assert.deepEqual(open(TODOS, First.Last).drawn[0]?.data, { todos: ['one'] })
})

test('a reader that asks for the reply itself never gets an answer from before', async () => {
  await visited(TODOS, { todos: ['one'] })
  assert.deepEqual(open(TODOS, First.Reply).drawn, [{ data: null, error: null, isLoading: true }])
})

for (const [status, body, why] of [
  [404, { title: 'That todo is gone' }, 'That todo is gone'],
  [0, { title: 'refused' }, 'dominusd isn’t answering'],
] as const)
  test(`a remembered answer goes when reading it again ends with ${status}`, async () => {
    await visited(TODOS, { todos: ['one'] })
    const page = open(TODOS, First.Last)
    await settle()
    await lastAsk(TODOS).answer(body, status)
    assert.deepEqual([page.drawn.at(-1)?.data, page.drawn.at(-1)?.error], [null, why])
    assert.equal(open(TODOS, First.Last).drawn[0]?.data, null)
  })

test('after a lost connection, or with another backend, nothing from before is shown', async () => {
  await visited(TODOS, { todos: ['one'] })
  tell({ type: 'connection', data: { isUp: false } })
  assert.equal(open(TODOS, First.Last).drawn[0]?.data, null)
  await connected()
  await visited(TODOS, { todos: ['one'] })
  run = 'r2'
  seq = 0
  await connected()
  assert.equal(open(TODOS, First.Last).drawn[0]?.data, null)
})

test('a read is drawn for its own answer and the connection, and not for other changes', async () => {
  const page = open(TODOS, First.Current)
  await settle()
  await lastAsk(TODOS).answer({ todos: ['one'] })
  const was = page.drawn.length
  await changedState({ stale: 'another agent works' })
  assert.equal(page.drawn.length, was)
  await changed(TODOS)
  await lastAsk(TODOS).answer({ todos: ['two'] })
  assert.deepEqual(page.drawn.at(-1)?.data, { todos: ['two'] })
  tell({ type: 'connection', data: { isUp: false } })
  const seen = page.drawn.length
  await settle()
  assert.equal(page.drawn.length, seen + 1)
})

test('an age counts on with every change and every answer, and is drawn again only when it reads differently', async t => {
  let now = 100_000
  t.mock.method(Date, 'now', () => now)
  const drawn: string[] = []
  const Age = () => {
    drawn.push(useAges(ago => `${ago(90_000)} ago`))
    return null
  }
  drawAt(Age)
  open(TODOS, First.Current)
  await settle()
  await lastAsk(TODOS).answer({ todos: ['one'] })
  await changedState({ stale: 'an agent works' })
  assert.deepEqual(drawn, ['10s ago'])
  now += 5000
  await changedState({ stale: 'another agent works' })
  assert.deepEqual(drawn, ['10s ago', '15s ago'])
  now += 50_000
  await changed(TODOS)
  await lastAsk(TODOS).answer({ todos: ['one'] })
  assert.deepEqual(drawn, ['10s ago', '15s ago', '1m ago'])
  turn('hidden')
  now += 3_600_000
  await changedState({ stale: 'a third agent works' })
  now += 3_600_000
  await changedState({ stale: 'a fourth agent works' })
  assert.equal(drawn.length, 3, 'a hidden window counts nothing')
  turn('visible')
  await settle()
  assert.deepEqual(drawn.slice(3), ['2h 1m ago'])
})

test('a hidden window draws and reads nothing, knows the newest state, and catches up once when it shows', async () => {
  const page = open(TODOS, First.Current)
  const gone = open(SETTINGS, First.Current)
  await settle()
  await lastAsk(TODOS).answer({ todos: ['one'] })
  await lastAsk(SETTINGS).answer({ sections: [] })
  const states: unknown[] = []
  const State = () => {
    states.push(useLive().snapshot?.stale)
    return null
  }
  drawAt(State)
  await settle()
  const [drawn, told] = [page.drawn.length, asked(TODOS).length]
  turn('hidden')
  await changedState({ stale: 'first' }, [TODOS, SETTINGS])
  await changedState({ stale: 'second' }, [TODOS, SETTINGS])
  gone.close()
  await settle()
  assert.deepEqual([page.drawn.length, asked(TODOS).length, states], [drawn, told, ['']])
  turn('visible')
  await settle()
  assert.deepEqual([asked(TODOS).length, asked(SETTINGS).length, states], [told + 1, 1, ['', 'second']])
  await lastAsk(TODOS).answer({ todos: ['two'] })
  assert.deepEqual(page.drawn.at(-1)?.data, { todos: ['two'] })
})

test('a hidden window still hears that the connection was lost, and that it is back', async () => {
  const page = open(TODOS, First.Current)
  await settle()
  turn('hidden')
  const drawn = page.drawn.length
  tell({ type: 'connection', data: { isUp: false } })
  await settle()
  assert.ok(page.drawn.length > drawn)
  turn('visible')
})

test('settings are read once, whoever uses them, and again only when they changed', async () => {
  const first = open(SETTINGS, First.Once)
  await settle()
  const second = open(SETTINGS, First.Once)
  await settle()
  assert.equal(asked(SETTINGS).length, 1, 'one that comes while they are read waits for the same answer')
  await lastAsk(SETTINGS).answer({ sections: ['a'] })
  assert.deepEqual([first, second].map(p => p.drawn.at(-1)?.data), [{ sections: ['a'] }, { sections: ['a'] }])
  first.close()
  const third = open(SETTINGS, First.Once)
  await settle()
  await changed(TODOS)
  assert.deepEqual([third.drawn[0]?.data, asked(SETTINGS).length], [{ sections: ['a'] }, 1])
  await changed(SETTINGS)
  assert.equal(asked(SETTINGS).length, 2)
  await lastAsk(SETTINGS).answer({ sections: ['b'] })
  assert.deepEqual([second, third, open(SETTINGS, First.Once)].map(p => p.drawn.at(-1)?.data), Array(3).fill({ sections: ['b'] }))
})

test('settings that changed while the connection was lost reach a page that stayed open', async () => {
  const page = open(SETTINGS, First.Once)
  await settle()
  await lastAsk(SETTINGS).answer({ sections: ['a'] })
  tell({ type: 'connection', data: { isUp: false } })
  seq += 3
  await connected()
  assert.equal(asked(SETTINGS).length, 2)
  await lastAsk(SETTINGS).answer({ sections: ['b'] })
  assert.deepEqual(page.drawn.at(-1)?.data, { sections: ['b'] })
})

test('how old an answer is counts from the last good one, also when it was the same', async t => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const page = open(TODOS, First.Last)
  await settle()
  await lastAsk(TODOS).answer({ todos: ['one'] })
  now = 5000
  await changed(TODOS)
  await lastAsk(TODOS).answer({ todos: ['one'] })
  now = 9000
  await changed(TODOS)
  await lastAsk(TODOS).answer({ title: 'broken' }, 500)
  assert.deepEqual([page.drawn.at(-1)?.data, page.heardAt()], [{ todos: ['one'] }, 5000])
})

test('what is acted on waits for an answer heard since the page opened', async () => {
  await visited(TODOS, { todos: ['one'] }, First.Current)
  const page = open(TODOS, First.Current)
  let got: unknown = 'nothing yet'
  void page.confirmed().then(data => void (got = data))
  await settle()
  assert.equal(got, 'nothing yet')
  await lastAsk(TODOS).answer({ todos: ['two'] })
  assert.deepEqual([got, await page.confirmed()], [{ todos: ['two'] }, { todos: ['two'] }])
})

test('nothing is acted on from memory while this window changes something, unless it only marks what was seen or asks for news', async () => {
  await visited(TODOS, { todos: ['one'] })
  const first = () => open(TODOS, First.Current).drawn[0]?.data
  const seen = ['/v1/agents/a1/marks', '/v1/agents/a1/chat/messages', '/v1/logs/chats/local/view', '/v1/tickets/refresh?fresh=false', '/v1/prs/refresh?wait=true'].map(path => call('PUT', path))
  assert.deepEqual(first(), { todos: ['one'] })
  const change = call('POST', '/v1/todos/t1/retry')
  assert.equal(first(), null)
  await Promise.all(calls.map(c => c.answer({})))
  await Promise.all([...seen, change])
  assert.equal(first(), null, 'the backend has not said yet what changed')
})

test('what a save answers is shown at once to every reader of the settings, over a read still under way', async () => {
  const pages = [open(SETTINGS, First.Once), open(SETTINGS, First.Current)]
  await settle()
  await lastAsk(SETTINGS).answer({ sections: ['a'] })
  await changed(SETTINGS)
  const before = lastAsk(SETTINGS)
  const saved = saveSettings({ a: 1 })
  await calls.at(-1)?.answer({ sections: ['b'] })
  await saved
  assert.deepEqual(pages.map(p => p.drawn.at(-1)?.data), Array(2).fill({ sections: ['b'] }))
  await before.answer({ sections: ['a'] })
  assert.deepEqual(pages.map(p => p.drawn.at(-1)?.data), Array(2).fill({ sections: ['b'] }))
})

test('an older backend, that doesn’t say what changed for everything, is asked each time', async () => {
  tell({ type: 'connection', data: { isUp: false } })
  tell({ type: 'connection', data: { isUp: true } })
  tell({ type: 'snapshot', data: { ...state, revs: {} } })
  await settle()
  await visited(SETTINGS, { sections: ['a'] }, First.Once)
  const again = open(SETTINGS, First.Once)
  await settle()
  assert.deepEqual([again.drawn[0]?.data, asked(SETTINGS).length], [null, 2])
})
