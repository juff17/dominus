import assert from 'node:assert/strict'
import { test } from 'node:test'
import { quiet } from './quiet.ts'

test('a quiet moment is two seconds without a touch, once the app is idle', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const win = new EventTarget()
  const idle: (() => void)[] = []
  Object.assign(globalThis, { window: win, requestIdleCallback: (run: () => void) => idle.push(run) })
  const pass = (ms: number) => {
    now += ms
    t.mock.timers.tick(ms)
  }
  let isQuiet = false
  const waited = quiet().then(() => {
    isQuiet = true
  })
  pass(1500)
  win.dispatchEvent(new Event('keydown'))
  pass(1500)
  assert.equal(idle.length, 0, 'a key starts the wait again')
  pass(500)
  assert.equal(idle.length, 1)
  win.dispatchEvent(new Event('pointermove'))
  idle.shift()?.()
  pass(1999)
  assert.deepEqual([idle.length, isQuiet], [0, false], 'a hand that came back before the app was idle does too')
  pass(1)
  idle.shift()?.()
  await waited
  assert.equal(isQuiet, true)
})
