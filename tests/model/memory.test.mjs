import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { fc, holds, runs } from '../property.ts'
import { SENDS_AFTER_A_RESTART } from './gaps.mjs'
import { ORDERS, play } from './memory.mjs'

const FAULTS = join(import.meta.dirname, '../chaos/fault.mjs')
const RANDOM = 'random orders of events in memory match the simple version'

holds(RANDOM, fc.asyncProperty(ORDERS, play), runs(2000))

if (!process.env.FUZZ_GAP) {
  test('a bug that sends again after a restart is caught', () => {
    /** @type {NodeJS.ProcessEnv} */
    const env = { ...process.env, FUZZ_GAP: JSON.stringify(SENDS_AFTER_A_RESTART) }
    delete env.NODE_TEST_CONTEXT
    const { status, stdout } = spawnSync(process.execPath, ['--import', FAULTS, '--test-reporter=spec', import.meta.filename], { env, encoding: 'utf8' })
    assert.notEqual(status, 0, 'the bug was not caught')
    assert.match(stdout, /sent again/)
  })
}
