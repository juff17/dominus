import assert from 'node:assert/strict'
import { test } from 'node:test'
import { askOf } from './logs-context.ts'
import { cpuMs } from '../../../tests/cpu.ts'

test('a prompt names the selections in it, and a long run of brackets is read at once', () => {
  assert.deepEqual(askOf({ prompt: 'why [2 lines · web 10:00 #k3] and [1 line #k12] [#k3]?' })?.refs, ['k3', 'k12'])
  assert.ok(cpuMs(() => assert.deepEqual(askOf({ prompt: '["'.repeat(30_000) })?.refs, [])) < 500)
})
