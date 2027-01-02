import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { REPO } from '../harness.mjs'
import { until } from './ask.mjs'
import { client, world } from './world.mjs'

const FIRST_START_MS = 40_000

test('dominusd keeps its converted code for the next start, and hands the place of it to nothing it runs', async t => {
  const w = await world()
  t.after(() => w.close())
  const told = join(w.root, 'told')
  const claude = join(w.bin, 'claude')
  const [first, ...rest] = readFileSync(claude, 'utf8').split('\n')
  writeFileSync(claude, [first, `printf '%s\\n' "[$NODE_COMPILE_CACHE]" >> '${told}'`, ...rest].join('\n'))
  const child = spawn(join(REPO, 'backend/bin/dominusd'), ['--stay'], { env: w.env, stdio: 'ignore' })
  const ended = once(child, 'exit')
  t.after(() => child.kill('SIGKILL'))
  const api = client(w.sock)
  await until('the agents', () => api.get('/v1/snapshot').then(r => r.status === 200 && r.body.agents.length > 0, () => false), FIRST_START_MS)
  await until('claude to be run', () => existsSync(told) && readFileSync(told, 'utf8').endsWith('\n'))
  assert.deepEqual([...new Set(readFileSync(told, 'utf8').trim().split('\n'))], ['[]'])
  child.kill('SIGTERM')
  await ended
  const kept = readdirSync(join(w.env.XDG_CACHE_HOME, 'dominus', 'node'), { recursive: true, withFileTypes: true }).filter(f => f.isFile())
  assert.ok(kept.length > 100, `${kept.length} files kept`)
})
