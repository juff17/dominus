import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { fc, holds, runs } from '../property.ts'
import { APPROVES_WITHOUT_LEAVE, LOSES_WHAT_WAITS, SENDS_AFTER_A_RESTART } from './gaps.mjs'
import { ORDERS, play } from './memory.mjs'

const FAULTS = join(import.meta.dirname, '../chaos/fault.mjs')
const RANDOM = 'random orders of events in memory match the simple version'

holds(RANDOM, fc.asyncProperty(ORDERS, play), runs(2000))

const PLANTED = [
  { bug: 'sends again after a restart', gap: SENDS_AFTER_A_RESTART, says: /sent again/ },
  { bug: 'lets an agent approve what is yours', gap: APPROVES_WITHOUT_LEAVE, says: /without a yes/ },
  { bug: 'puts away what still waits', gap: LOSES_WHAT_WAITS, says: /simple version differ/ },
]

for (const { bug, gap, says } of process.env.FUZZ_GAP ? [] : PLANTED) {
  test(`a bug that ${bug} is caught`, () => {
    /** @type {NodeJS.ProcessEnv} */
    const env = { ...process.env, FUZZ_GAP: JSON.stringify(gap) }
    delete env.NODE_TEST_CONTEXT
    const { status, stdout } = spawnSync(process.execPath, ['--import', FAULTS, '--test-reporter=spec', import.meta.filename], { env, encoding: 'utf8' })
    assert.notEqual(status, 0, 'the bug was not caught')
    assert.match(stdout, says)
  })
}
