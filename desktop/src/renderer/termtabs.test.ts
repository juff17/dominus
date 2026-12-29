import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NO_TERMS, type Panel, ended, hidden, withJob, withShell, without } from './termtabs.ts'

const names = (p: Panel) => p.terms.map(t => t.name)
const three = withShell(withShell(withShell(NO_TERMS, 'a'), 'b'), 'c')
const login = { id: 'j', name: 'Log in to github.com', argv: ['gh'], done: () => {} }

test('a new terminal opens the panel, shows itself and takes the lowest free number', () => {
  assert.deepEqual([names(three), three.at, three.isOpen], [['Terminal 1', 'Terminal 2', 'Terminal 3'], 'c', true])
  assert.deepEqual(names(withShell(without(three, 'b'), 'd')), ['Terminal 1', 'Terminal 3', 'Terminal 2'])
})

test('closing the shown terminal shows the one after it, or the one before when it was last, and closing another keeps the shown one', () => {
  assert.equal(without({ ...three, at: 'b' }, 'b').at, 'c')
  assert.equal(without(three, 'c').at, 'b')
  assert.equal(without(three, 'a').at, 'c')
})

test('closing the last terminal closes the panel', () => {
  assert.deepEqual(without(withShell(NO_TERMS, 'a'), 'a'), NO_TERMS)
})

test('a login gets its own tab, and starting it again replaces that tab', () => {
  const once = withJob(three, login)
  assert.deepEqual([once.terms.length, once.at], [4, 'j'])
  const twice = withJob(once, { ...login, id: 'k' })
  assert.deepEqual([twice.terms.map(t => t.id), twice.at], [['a', 'b', 'c', 'k'], 'k'])
})

test('hiding the panel keeps running terminals and drops a login that ended', () => {
  const running = withJob(three, login)
  assert.deepEqual(hidden(running).terms, running.terms)
  const done = ended(running, 'j')
  assert.equal(done.at, 'j')
  assert.deepEqual([hidden(done).terms.map(t => t.id), hidden(done).at, hidden(done).isOpen], [['a', 'b', 'c'], 'c', false])
})
