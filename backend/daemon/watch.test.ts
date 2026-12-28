import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { retireAgentd, ticker } from './watch.ts'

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

test('stopping the ticker lets the tick in hand finish, and starts no other', async () => {
  let ticks = 0
  const inHand = Promise.withResolvers<void>()
  let isOver = false
  const t = ticker(async () => {
    ticks++
    await inHand.promise
  })
  void t.ended.then(() => (isOver = true))
  t.stop()
  await new Promise(setImmediate)
  assert.deepEqual([ticks, isOver], [1, false])
  inHand.resolve()
  await t.ended
  assert.equal(ticks, 1)
})
