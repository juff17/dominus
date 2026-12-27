import assert from 'node:assert/strict'
import { test } from 'node:test'
import { noTally, tallyOf } from './tally.ts'

test('jobs are counted by how they stand, and the most urgent one is named', () => {
  const jobs = [
    { name: 'lint', state: 'success' },
    { name: 'e2e', state: 'running' },
    { name: 'unit', state: 'failed' },
    { name: 'api', state: 'failed' },
    { name: 'deploy', state: 'manual' },
    { name: 'notify', state: 'pending' },
  ] as const
  assert.deepEqual(tallyOf(jobs), { passed: 1, failed: 2, running: 1, manual: 1, waiting: 1, canceled: 0, job: 'unit' })
  assert.equal(tallyOf(jobs.filter(j => j.state !== 'failed')).job, 'deploy')
})

test('a skipped job and an optional one that failed don’t count, and nothing is named once all passed', () => {
  assert.deepEqual(tallyOf([{ name: 'a', state: 'success' }, { name: 'b', state: 'skipped' }, { name: 'c', state: 'failed', optional: true }]), { ...noTally(), passed: 1 })
  assert.deepEqual(tallyOf([]), { passed: 0, failed: 0, running: 0, manual: 0, waiting: 0, canceled: 0, job: '' })
})
