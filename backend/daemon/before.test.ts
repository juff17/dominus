import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const root = mkdtempSync(join(tmpdir(), 'before-'))
after(() => rmSync(root, { recursive: true, force: true }))
Object.assign(process.env, { XDG_RUNTIME_DIR: root, XDG_STATE_HOME: root, AGENT_HUB_LOG_DIR: root })
const { stillSending, waitFor } = await import('./before.ts')
const { SENDING, dropSendingMark, markSending, sender } = await import('../agents/sending.ts')
const { signaled } = await import('../agents/lifetime.ts')
const { procStart, readStat } = await import('../core/procfs.ts')

const startOf = (pid: number) => procStart(readStat(pid))
async function older() {
  const path = join(root, 'daemon', 'dominusd.ts')
  mkdirSync(join(root, 'daemon'), { recursive: true })
  writeFileSync(path, "process.on('SIGTERM', () => {})\nsetInterval(() => {}, 1000)\nconsole.log('up')\n")
  const child = spawn(process.execPath, [path], { stdio: ['ignore', 'pipe', 'ignore'] })
  await once(child.stdout, 'data')
  return { child, pid: child.pid ?? assert.fail('no pid') }
}
const mark = (value: unknown) => writeFileSync(SENDING, JSON.stringify(value))

test('the mark names its process and when that started, so a pid used again is not taken for it', async () => {
  markSending()
  assert.equal(sender()?.pid, process.pid)
  assert.equal(stillSending(), undefined, 'its own mark')
  dropSendingMark()
  assert.equal(sender(), null)
  const { child, pid } = await older()
  try {
    mark({ pid, start: startOf(pid) })
    assert.equal(stillSending()?.pid, pid)
    dropSendingMark()
    assert.equal(sender()?.pid, pid, 'the mark of another process stays')
    mark({ pid, start: '1' })
    assert.equal(sender(), null)
    assert.equal(stillSending(), undefined)
  } finally {
    child.kill('SIGKILL')
  }
})

test('one that never ends is killed at the limit, and gone before the wait is over', async () => {
  const { child, pid } = await older()
  const ended = once(child, 'exit')
  let isListening = false
  await waitFor({ pid, start: startOf(pid) }, async server => {
    isListening = true
    server.on('close', () => (isListening = false))
    server.listen(join(root, 'api.sock'))
    await once(server, 'listening')
  }, 200)
  assert.equal(isListening, false, 'the socket is free for the next server')
  assert.equal(stillSending(), undefined)
  assert.deepEqual(await ended, [null, 'SIGKILL'])
})

test('a process that ended just before it is signaled is no error', async () => {
  const child = spawn('true')
  await once(child, 'exit')
  assert.equal(signaled(child.pid ?? 0, 'SIGKILL'), false)
})
