import assert from 'node:assert/strict'
import { test } from 'node:test'
import { respawnOnce } from './respawn.ts'

test('two asks to respawn one job at once run it once; another job, or a later ask, runs again', async () => {
  let runs = 0
  let finish: () => void = () => {}
  const respawn = () =>
    new Promise<{ ok: boolean; out: string; err: string; exit: number | null }>(resolve => {
      runs++
      finish = () => resolve({ ok: true, out: '', err: '', exit: 0 })
    })
  const a = respawnOnce('job-1', respawn)
  const b = respawnOnce('job-1', respawn)
  assert.equal(runs, 1)
  finish()
  assert.deepEqual(await a, await b)
  void respawnOnce('job-2', respawn)
  assert.equal(runs, 2)
  finish()
  void respawnOnce('job-1', respawn)
  assert.equal(runs, 3, 'once the first ended, a new ask runs')
  finish()
})
