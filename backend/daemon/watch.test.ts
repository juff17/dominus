import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { atMostEvery, retireAgentd, watchFolder } from './watch.ts'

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
    retireAgentd(run)
    assert.equal(await ended(old), 'ended', 'the old agentd got SIGTERM')
    writeFileSync(join(run, 'agentd.pid'), String(other.pid))
    retireAgentd(run)
    assert.equal(await Promise.race([ended(other), answers(other)]), 'answered', 'a reused pid is not signalled')
    rmSync(join(run, 'agentd.pid'))
    retireAgentd(run)
  } finally {
    old.kill()
    other.kill()
    rmSync(run, { recursive: true, force: true })
  }
})

const soon = async (isSo: () => boolean) => {
  const end = Date.now() + 5000
  // ast-grep-ignore: await-in-loop
  while (!isSo() && Date.now() < end) await new Promise(r => setTimeout(r, 5))
  assert.ok(isSo())
}

test('many asks run at once, then at most once in each gap, and none after a stop', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1000
  t.mock.method(performance, 'now', () => now)
  let runs = 0
  const capped = atMostEvery(200, () => void runs++)
  const pass = (ms: number) => {
    now += ms
    t.mock.timers.tick(ms)
  }
  for (let i = 0; i < 5; i++) capped.ask()
  pass(0)
  assert.equal(runs, 1)
  for (let i = 0; i < 5; i++) capped.ask()
  pass(199)
  assert.equal(runs, 1)
  pass(1)
  assert.equal(runs, 2)
  capped.ask()
  capped.stop()
  capped.ask()
  pass(1000)
  assert.equal(runs, 2)
})

test('a folder is watched once it is there, again after it is replaced, and not after a stop', async () => {
  const root = mkdtempSync(join(tmpdir(), 'watch-folder-'))
  const dir = join(root, 'sessions')
  let n = 0
  const w = watchFolder(dir, () => void n++)
  try {
    assert.equal(n, 0, 'nothing there yet')
    const replaced = async () => {
      rmSync(dir, { recursive: true, force: true })
      w.look()
      mkdirSync(dir)
      n = 0
      w.look()
      assert.equal(n, 1, 'what was written before the watch began counts as a change')
      writeFileSync(join(dir, 'one.json'), '{}')
      await soon(() => n > 1)
    }
    await replaced()
    await replaced()
    w.stop()
    n = 0
    let heard = 0
    const other = watchFolder(dir, () => void heard++)
    heard = 0
    try {
      writeFileSync(join(dir, 'late.json'), '{}')
      await soon(() => heard > 0)
    } finally {
      other.stop()
    }
    assert.equal(n, 0, 'nothing is told after a stop')
  } finally {
    w.stop()
    rmSync(root, { recursive: true, force: true })
  }
})
