import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ownedBy } from './owned.ts'

function held() {
  const stopped: string[] = []
  return { stopped, items: ownedBy<string>(x => stopped.push(x)) }
}

test('only the window that opened an item can reach or close it', () => {
  const { stopped, items } = held()
  items.set(1, 't1', 'first')
  assert.equal(items.get(2, 't1'), undefined)
  items.close(2, 't1')
  assert.deepEqual(stopped, [])
  assert.equal(items.get(1, 't1'), 'first')
  items.close(1, 't1')
  assert.deepEqual(stopped, ['first'])
})

test('two windows can use the same id without touching each other', () => {
  const { stopped, items } = held()
  items.set(1, 't1', 'first')
  items.set(2, 't1', 'second')
  items.close(2, 't1')
  assert.deepEqual(stopped, ['second'])
  assert.equal(items.get(1, 't1'), 'first')
})

test('a window that goes takes only its own items, and quitting takes the rest', () => {
  const { stopped, items } = held()
  items.set(1, 'a', '1a')
  items.set(1, 'b', '1b')
  items.set(12, 'a', '12a')
  items.closeOwned(1)
  assert.deepEqual(stopped, ['1a', '1b'])
  assert.equal(items.count(), 1)
  items.closeAll()
  assert.deepEqual(stopped, ['1a', '1b', '12a'])
  assert.equal(items.count(), 0)
})

test('a forgotten item is not stopped again', () => {
  const { stopped, items } = held()
  items.set(1, 'a', '1a')
  items.forget(1, 'a')
  items.closeAll()
  assert.deepEqual(stopped, [])
})
