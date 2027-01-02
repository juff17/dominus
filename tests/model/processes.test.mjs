import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fc, holds, runs } from '../property.ts'
import { SENDS_AFTER_A_RESTART } from './gaps.mjs'
import { ORDERS, play } from './processes.mjs'

holds('random orders of events against a real dominusd send nothing twice, lose nothing and send only what you approved', fc.asyncProperty(ORDERS, play), runs(12))

test('a bug that sends again after a restart is caught there too', async () => {
  await assert.rejects(play([{ do: 'kill', target: 'comment', point: 'before-outcome' }], SENDS_AFTER_A_RESTART), /left the comment|was sent \d+ times/)
})
