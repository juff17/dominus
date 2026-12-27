import assert from 'node:assert/strict'
import { test } from 'node:test'
import { workSet } from './work.ts'

test('work is busy until everything tracked, failures and late additions too, has settled', async () => {
  const w = workSet()
  assert.equal(w.busy(), false)
  let finish = (): void => {}
  const first = w.track(new Promise<void>(resolve => (finish = resolve)))
  void w.track(Promise.reject(new Error('no'))).catch(() => {})
  assert.equal(w.busy(), true)
  let isSettled = false
  const waited = w.settled().then(() => (isSettled = true))
  let finishLate = (_: string): void => {}
  const late = w.track(new Promise<string>(resolve => (finishLate = resolve)))
  finish()
  await new Promise(r => setImmediate(r))
  assert.deepEqual([isSettled, w.busy()], [false, true], 'the late one is still under way')
  finishLate('late')
  await waited
  assert.equal(w.busy(), false)
  await first
  assert.equal(await late, 'late')
})
