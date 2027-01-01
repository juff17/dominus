import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'

import { createHost } from '../../backend/agents/coders/host.ts'
import { playwrightServers } from '../../backend/agents/playwright.ts'
import { processes } from '../../backend/core/procfs.ts'
import { logger } from '../../backend/core/log.ts'
import { run } from '../../backend/core/proc.ts'
import { tmuxOf } from '../../backend/core/tmux.ts'
import { reloadPlaywright } from '../../backend/services/settings/playwright.ts'
import { needs } from '../fixtures/shell/lib.mjs'
import { REPO, sandbox } from '../harness.mjs'

const skip = needs('tmux')
const log = logger('test')

async function hosted(t, { draft = '', columns = 160 } = {}) {
  const box = sandbox('reconnect')
  const { tabs } = tmuxOf({ log, run: args => run(args, { env: box.env, timeout: 30_000 }), socket: box.env.DOMINUS_JOBS_SOCKET })
  t.after(() => {
    spawnSync('tmux', ['-L', box.env.DOMINUS_JOBS_SOCKET, 'kill-server'], { env: box.env })
    box.cleanup()
  })
  const pidFile = join(box.root, 'pid')
  const server = box.write('playwright-mcp', 'setInterval(() => {}, 1000)\n')
  const program = box.write('bin/prompt-box', `#!/bin/sh\nexec '${process.execPath}' '${join(REPO, 'tests/fixtures/hub/prompt-box.mjs')}' '${server}' '${pidFile}' '${draft}'\n`)
  chmodSync(program, 0o755)
  const host = createHost({ dir: join(box.root, 'jobs'), tmux: tabs, log })
  const started = await host.start({ coder: 'claude', cwd: box.home, program, argv: [], name: 'a tester' })
  assert.ok(started.ok, JSON.stringify(started))
  const pid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0)
  const servers = () => playwrightServers(pid(), processes())
  for (const end = Date.now() + 20_000; !(pid() && servers().length) && Date.now() < end; ) await sleep(50)
  const jobId = started.job.id
  assert.ok((await tabs('resize-window', '-t', `${jobId}:`, '-x', String(columns), '-y', '30')).ok)
  const reload = () => reloadPlaywright({ tabs, hidden: tabs, host, claude: () => '/none/claude', readyMs: draft ? 600 : 5000, sentMs: 10_000 }, { id: 's1', jobId, pid: pid(), cwd: box.home, pane: null })
  return { host, jobId, servers, reload }
}

test('a hosted agent gets a new Playwright through its own prompt box, and keeps working', { skip }, async t => {
  const { host, jobId, servers, reload } = await hosted(t)
  const before = servers()
  assert.equal(before.length, 1)
  assert.deepEqual(await reload(), { how: 'sent', err: '' })
  const after = servers()
  assert.ok(after.some(pid => !before.includes(pid)), `${before} is still the only one: ${after}`)
  assert.match((await host.capture(jobId)).out, /Reconnected to plugin:playwright:playwright/)
})

test('a window so narrow that the command wraps still reloads it', { skip }, async t => {
  const { servers, reload } = await hosted(t, { columns: 36 })
  const before = servers()
  assert.deepEqual(await reload(), { how: 'sent', err: '' })
  assert.ok(servers().some(pid => !before.includes(pid)))
})

test('a hosted agent whose prompt box holds a draft is left alone', { skip }, async t => {
  const { host, jobId, servers, reload } = await hosted(t, { draft: 'half a thought' })
  const before = servers()
  assert.equal((await reload()).how, 'busy')
  assert.deepEqual(servers(), before)
  assert.match((await host.capture(jobId)).out, /❯ half a thought/)
})
