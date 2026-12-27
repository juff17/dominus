import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { retireAgentd, ticker } from './watch.ts'

async function sleeper(arg: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['-e', "setInterval(() => {}, 1000); console.log('up')", arg], { stdio: ['ignore', 'pipe', 'ignore'] })
  await once(child.stdout, 'data')
  return child
}
const ended = (c: ChildProcess, ms: number) => Promise.race([new Promise(r => c.once('exit', () => r(true))), sleep(ms).then(() => false)])

test('an agentd from before the merge is stopped; a pid that is something else now is left alone', async () => {
  const run = mkdtempSync(join(tmpdir(), 'watch-'))
  const old = await sleeper('/x/backend/agents/agentd.ts')
  const other = await sleeper('something-else')
  try {
    writeFileSync(join(run, 'agentd.pid'), String(old.pid))
    retireAgentd(run)
    assert.equal(await ended(old, 3000), true, 'the old agentd got SIGTERM')
    writeFileSync(join(run, 'agentd.pid'), String(other.pid))
    retireAgentd(run)
    assert.equal(await ended(other, 300), false, 'a reused pid is not signalled')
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
  let inTick = false
  const t = ticker(async () => {
    inTick = true
    ticks++
    await sleep(50)
    inTick = false
  })
  await sleep(10)
  t.stop()
  assert.equal(inTick, true)
  await t.ended
  assert.equal(inTick, false)
  assert.equal(ticks, 1)
})
