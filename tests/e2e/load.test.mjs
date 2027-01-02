import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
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

test('the turn hook hears dominusd’s yes, and lets the command go when there is none', async t => {
  const w = await world()
  t.after(() => w.close())
  const logs = join(w.root, 'hook-logs')
  const ask = () => {
    const r = spawnSync(process.execPath, [join(CONF, 'bin', 'lib', 'turn.ts'), 'claude', '20'], { env: { ...w.env, AGENT_HUB_LOG_DIR: logs, AGENT_HUB_LOG_LEVEL: 'debug' }, input: JSON.stringify({ tool_input: { command: 'make check' }, cwd: '/' }), encoding: 'utf8', timeout: 30_000 })
    assert.deepEqual([r.status, r.stdout], [0, ''])
    return readdirSync(logs).map(f => readFileSync(join(logs, f), 'utf8')).join('').match(/"how":"[^"]+"/g)?.at(-1)
  }
  assert.equal(ask(), '"how":"no answer"')
  await w.dominusd()
  assert.equal(ask(), '"how":"started"')
})
