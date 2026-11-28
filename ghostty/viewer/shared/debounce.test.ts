import assert from 'node:assert/strict'
import { test } from 'node:test'

import { debounce } from './debounce.ts'

test('a burst of calls runs fn once, after the last of them', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let runs = 0
  const settle = debounce(() => runs++, 150)
  for (let i = 0; i < 10; i++) {
    settle()
    t.mock.timers.tick(50)
  }
  assert.equal(runs, 0)
  t.mock.timers.tick(150)
  assert.equal(runs, 1)
  settle()
  t.mock.timers.tick(150)
  assert.equal(runs, 2)
})
