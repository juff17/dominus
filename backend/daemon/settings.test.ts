import assert from 'node:assert/strict'
import { test } from 'node:test'
import { plainValues } from './settings.ts'

test('the change log keeps switch, choice and number values and leaves out lists, text and unknown keys', () => {
  const patch = {
    'sandbox.localSockets': false,
    'general.codeColors': 'nord',
    'monitors.githubPoll': 90,
    'monitors.logs.envs': ['local', 'qa'],
    automations: [],
    'general.folder': '~/code',
    'nope.unknown': true,
  }
  assert.deepEqual(plainValues(patch), { 'sandbox.localSockets': false, 'general.codeColors': 'nord', 'monitors.githubPoll': 90 })
})
