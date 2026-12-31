import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memory } from './memory.ts'

const LIMITS = { entries: 3, size: 1000, each: 400, settleMs: 1000 }
const TODOS = '/v1/todos'
const PRS = '/v1/prs'
const list = (...ids: string[]) => ({ items: ids.map(id => ({ id, tags: ['a', 'b'] })) })
const kept = (limits: Partial<typeof LIMITS> = {}) => {
  const clock = { at: 0 }
  const m = memory({ ...LIMITS, ...limits }, () => clock.at)
  const read = <T>(path: string, body: T): T => m.heard(m.ask(path), body)
  return { m, read, clock }
}

test('an answer with the same content keeps the object it had, and another one takes its place', () => {
  const { m, read } = kept()
  const first = read(TODOS, list('one', 'two'))
  assert.equal(read(TODOS, list('one', 'two')), first)
  assert.equal(m.last(TODOS), first)
  for (const other of [list('two', 'one'), list('one'), { items: list('one', 'two').items, more: undefined }, { items: { 0: list('one').items[0], 1: list('two').items[0] } }]) {
    const next = read(TODOS, other)
    assert.equal(next, other)
    assert.equal(m.last(TODOS), other)
  }
})

test('what changed since is no longer current, but is still the last answer, until it is read again', () => {
  const { m, read } = kept()
  const todos = read(TODOS, list('one'))
  const prs = read(PRS, list('two'))
  m.changed(path => path === TODOS)
  assert.deepEqual([m.current(TODOS), m.last(TODOS), m.current(PRS)], [null, todos, prs])
  read(TODOS, list('one'))
  assert.equal(m.current(TODOS), todos)
})

test('an answer that was on its way when the change came is not current', () => {
  const { m } = kept()
  const ask = m.ask(TODOS)
  m.changed(() => true)
  const todos = m.heard(ask, list('one'))
  assert.deepEqual([m.current(TODOS), m.last(TODOS)], [null, todos])
})

test('an answer on its way when everything was cleared is not kept, and one overtaken by a later answer isn’t either', () => {
  const { m, read } = kept()
  const lost = m.ask(TODOS)
  m.clear()
  m.heard(lost, list('old'))
  assert.equal(m.last(TODOS), null)
  const slow = m.ask(TODOS)
  const later = read(TODOS, list('new'))
  m.heard(slow, list('old'))
  assert.equal(m.last(TODOS), later)
})

test('an answer that failed, or says it did, takes the one before with it', () => {
  const { m, read } = kept()
  read(TODOS, list('one'))
  m.failed(m.ask(TODOS))
  assert.equal(m.last(TODOS), null)
  for (const failed of [{ choices: [], problem: 'Docker isn’t running' }, { details: null, err: 'Jira didn’t answer' }]) {
    read(TODOS, { choices: ['a'], problem: null })
    assert.ok(m.last(TODOS))
    read(TODOS, failed)
    assert.equal(m.last(TODOS), null)
  }
})

test('nothing is current while a change goes out, nor until the backend has had time to say what it changed', async () => {
  const { m, read, clock } = kept()
  const todos = read(TODOS, list('one'))
  let answer = () => {}
  const write = m.wrote(new Promise<void>(done => void (answer = done)))
  assert.deepEqual([m.current(TODOS), m.last(TODOS)], [null, todos])
  answer()
  await write
  assert.equal(m.current(TODOS), null)
  clock.at = LIMITS.settleMs
  assert.equal(m.current(TODOS), todos)
  await assert.rejects(m.wrote(Promise.reject(new Error('refused'))))
  assert.equal(m.current(TODOS), null, 'a change that failed may still have changed something')
})

test('the one not looked at for longest goes first, when there are too many or they are too big', () => {
  const { m, read } = kept()
  for (const path of ['/a', '/b', '/c']) read(path, { path })
  m.last('/a')
  read('/d', { path: '/d' })
  assert.deepEqual(['/a', '/b', '/c', '/d'].map(p => m.last(p) !== null), [true, false, true, true])
  const big = { text: 'x'.repeat(360) }
  for (const path of ['/e', '/f', '/g']) read(path, { ...big, path })
  assert.deepEqual(['/e', '/f', '/g'].map(p => m.last(p) !== null), [false, true, true])
})

test('an answer too big to keep is handed on but not kept, whatever makes it big', () => {
  const { m, read } = kept()
  for (const big of [{ text: 'x'.repeat(500) }, { rows: Array.from({ length: 200 }, (_, i) => i) }, new Uint8Array(500)]) {
    read(TODOS, list('small'))
    assert.equal(read(TODOS, big), big)
    assert.equal(m.last(TODOS), null)
  }
})
