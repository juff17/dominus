import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { CONF } from '../harness.mjs'
import { asker } from './ask.mjs'
import { world } from './world.mjs'

test('with the limit off every command may start, and an ask without its command is refused', async t => {
  const w = await world()
  t.after(() => w.close())
  const d = asker(await w.dominusd())
  const answer = await d.call('POST', '/v1/load/turns', { id: 'one', command: 'make check', cwd: '/' })
  assert.deepEqual([answer.status, answer.body], [200, { mayStart: true }])
  assert.equal((await d.call('POST', '/v1/load/turns', { id: 'one' })).status, 422)
})

test('the turn hook reaches dominusd, and lets the command go when there is none', async t => {
  const w = await world()
  t.after(() => w.close())
  const ask = () => {
    const r = spawnSync(process.execPath, [join(CONF, 'bin', 'lib', 'turn.ts'), 'claude', '20'], { env: { ...w.env, AGENT_HUB_LOG_LEVEL: 'debug' }, input: JSON.stringify({ tool_input: { command: 'make check' }, cwd: '/' }), encoding: 'utf8', timeout: 30_000 })
    return [r.status, r.stdout]
  }
  assert.deepEqual(ask(), [0, ''])
  await w.dominusd()
  assert.deepEqual(ask(), [0, ''])
})
