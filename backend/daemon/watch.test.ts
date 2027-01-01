import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { refresher, retireAgentd } from './watch.ts'

async function sleeper(arg: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['-e', "process.stdin.pipe(process.stdout); console.log('up')", arg], { stdio: ['pipe', 'pipe', 'ignore'] })
  await once(child.stdout, 'data')
  return child
}
const ended = (c: ChildProcess) => new Promise(r => (c.once('exit', () => r('ended')), setTimeout(() => r('still running'), 20_000).unref()))
const answers = (c: ChildProcess) => new Promise(r => (c.stdout?.once('data', () => r('answered')), c.stdin?.write('still there?')))

test('an agentd from before the merge is stopped; a pid that is something else now is left alone', async () => {
  const run = mkdtempSync(join(tmpdir(), 'watch-'))
  const old = await sleeper('/x/backend/agents/agentd.ts')
  const other = await sleeper('something-else')
  try {
    writeFileSync(join(run, 'agentd.pid'), String(old.pid))
    retireAgentd(join(run, 'agentd.pid'))
    assert.equal(await ended(old), 'ended', 'the old agentd got SIGTERM')
    writeFileSync(join(run, 'agentd.pid'), String(other.pid))
    retireAgentd(join(run, 'agentd.pid'))
    assert.equal(await Promise.race([ended(other), answers(other)]), 'answered', 'a reused pid is not signalled')
    rmSync(join(run, 'agentd.pid'))
    retireAgentd(join(run, 'agentd.pid'))
  } finally {
    old.kill()
    other.kill()
    rmSync(run, { recursive: true, force: true })
  }
})

test('what a folder says is told at once, then at most five times a second, and what a request wrote never waits for that', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1000
  t.mock.method(performance, 'now', () => now)
  let told = 0
  let woken = 0
  const refresh = refresher({ publish: () => void told++, wake: () => void woken++ })
  const pass = (ms: number) => {
    now += ms
    t.mock.timers.tick(ms)
  }
  for (let i = 0; i < 5; i++) refresh.noticed()
  pass(0)
  assert.deepEqual([told, woken], [1, 1])
  for (let i = 0; i < 5; i++) refresh.noticed()
  pass(100)
  assert.deepEqual([told, woken], [1, 1])
  for (let i = 0; i < 5; i++) refresh.written()
  pass(0)
  assert.deepEqual([told, woken], [2, 1], 'the app reads again only once it is told, so a second click soon after the first would show late')
  refresh.written()
  pass(20)
  assert.equal(told, 3)
  pass(80)
  assert.deepEqual([told, woken], [4, 2])
  refresh.written()
  refresh.stop()
  refresh.noticed()
  pass(1000)
  assert.deepEqual([told, woken], [4, 2])
})
