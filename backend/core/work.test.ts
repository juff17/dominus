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
  const waited = w.settled()
  const late = w.track(Promise.resolve('late'))
  finish()
  await waited
  assert.equal(w.busy(), false)
  await first
  assert.equal(await late, 'late')
})
