import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'

import { GH_URL, box, fixture } from '../../backend/services/monitors/watchers/fixtures/box.ts'
import { CLONE_URL } from '../fixtures/names.ts'
import { BIN } from '../harness.mjs'

test('stopping a watcher through its command ends Node and frees its lock', async t => {
  const b = box('watch-stop')
  b.routes(fixture('github_pr.json'))
  const env = b.env({ PATH: `${b.bin}:${dirname(process.execPath)}:/usr/bin:/bin`, AGENT_HUB_LOG_DIR: join(b.root, 'logs') })
  const child = spawn(join(BIN, 'dominus-watch-pr'), [GH_URL, '--session', 's1', '--interval', '60'], { env, cwd: b.clone(['origin', CLONE_URL]), stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  const ended = once(child, 'exit')
  t.after(() => {
    try {
      process.kill(-Number(child.pid), 'SIGKILL')
    } catch (err) {
      assert.equal(/** @type {NodeJS.ErrnoException} */ (err).code, 'ESRCH')
    }
    b.cleanup()
  })
  let said = ''
  for (const s of [child.stdout, child.stderr]) s.on('data', d => (said += d))
  const locks = () => (existsSync(b.cache) ? readdirSync(b.cache, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.lock')) : [])
  for (const end = Date.now() + 30_000; !locks().length && Date.now() < end; ) await sleep(20)
  assert.equal(locks().length, 1, `the watcher took no lock, so this test shows nothing: ${said}`)
  child.kill('SIGTERM')
  const [code] = await ended
  const why = 'Claude Code stops the command it started. Start Node with exec, and leave through process.exit, or the onExit cleanups never run and the lock stays.'
  assert.equal(code, 143, `${why} ${said}`)
  assert.deepEqual(locks(), [], why)
})
