import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { SANDBOX_MODES, STARTER_SETTING, type Starter, anySandboxed, sandboxMode, sandboxed } from './sandbox-policy.ts'
import { row } from '../settings/catalog.ts'
import { load } from '../settings/settings.ts'
process.env.AGENT_HUB_SETTINGS = '/nonexistent/agent-hub/settings.json'

process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'sandbox-policy-')), 'settings.json')

const STARTERS = Object.keys(STARTER_SETTING) as Starter[]
const SWITCHES: Record<Starter, string> = { task: 'newAgent.task.sandbox', todo: 'todo.handoff.sandbox', 'ticket-work': 'tickets.sandbox', 'ticket-review': 'tickets.sandbox' }

test('with each (the default), every starter goes by its own switch, and a start that asks is heard', () => {
  assert.equal(sandboxMode({}), 'each')
  for (const s of STARTERS) {
    assert.equal(sandboxed(s, {}), false, `${s} off by default`)
    assert.equal(sandboxed(s, { [SWITCHES[s]]: true }), true, `${s} on by its switch`)
  }
  assert.equal(sandboxed('task', { 'newAgent.task.sandbox': true }, false), false, 'the desktop switch turned off')
  assert.equal(sandboxed('task', {}, true), true, 'the desktop switch turned on')
  const tickets: Starter[] = ['ticket-work', 'ticket-review']
  assert.deepEqual(tickets.map(s => sandboxed(s, { 'tickets.sandbox': true })), [true, true], 'one Tickets switch for the worker and reviewer')
})

test('all or none decides for every starter at once, whatever their switches or a start asks', () => {
  const on = Object.fromEntries(STARTERS.map(s => [SWITCHES[s], true]))
  for (const s of STARTERS) {
    assert.equal(sandboxed(s, { 'sandbox.agents': 'all' }), true, s)
    assert.equal(sandboxed(s, { ...on, 'sandbox.agents': 'none' }), false, s)
    assert.equal(sandboxed(s, { 'sandbox.agents': 'none' }, true), false, `${s}: asked, but none says no`)
  }
  assert.equal(sandboxMode({ 'sandbox.agents': 'bogus' }), 'each', 'an unknown value is the default')
})

test('every starter switch is a real Settings row, and so is the master one', () => {
  const v = load() as unknown as Record<string, unknown>
  for (const key of [...Object.values(STARTER_SETTING), 'sandbox.agents']) assert.ok(key in v, key)
  assert.equal(v['sandbox.agents'], 'each')
  assert.deepEqual(row('sandbox.agents').choices.map(c => c.value), [...SANDBOX_MODES], 'the Settings row offers the modes the policy reads')
})

test('the installer sets the sandbox up when any agent would run in it', () => {
  assert.equal(anySandboxed({}), false)
  for (const s of STARTERS) assert.equal(anySandboxed({ [SWITCHES[s]]: true }), true, s)
  assert.equal(anySandboxed({ 'sandbox.agents': 'all' }), true)
  assert.equal(anySandboxed({ 'newAgent.task.sandbox': true, 'sandbox.agents': 'none' }), false)
})
