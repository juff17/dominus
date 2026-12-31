import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { takeLock } from './pr-lock.ts'

async function heldByAnother(t: TestContext, script: string) {
  const root = mkdtempSync(join(tmpdir(), 'pr-lock-'))
  const path = join(root, script)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, "console.log('up'); process.stdin.pipe(process.stdout)")
  const child = spawn(process.execPath, [path, 'url', '--session', 's1'], { stdio: ['pipe', 'pipe', 'ignore'] })
  t.after(() => {
    child.kill('SIGKILL')
    rmSync(root, { recursive: true, force: true })
  })
  await once(child.stdout, 'data')
  const base = join(root, 'pr_91')
  writeFileSync(`${base}.lock`, String(child.pid))
  writeFileSync(`${base}.lock-holder`, JSON.stringify({ session: 's1', pid: child.pid }))
  const answers = () => {
    child.stdin.write('still there?')
    return Promise.race([once(child.stdout, 'data').then(() => true), once(child, 'exit').then(() => false)])
  }
  return { base, child, answers }
}

test('the same session takes its lock back by stopping its old watcher', async t => {
  const { base, child } = await heldByAnother(t, 'services/monitors/watchers/pr.ts')
  const gone = once(child, 'exit')
  const lock = await takeLock(base, 's1')
  t.after(() => lock?.release())
  assert.ok(lock)
  assert.deepEqual(await gone, [null, 'SIGTERM'])
  assert.deepEqual(JSON.parse(readFileSync(`${base}.lock-holder`, 'utf8')), { session: 's1', pid: process.pid })
})

test('another session never takes the lock, and stops nothing', async t => {
  const { base, child, answers } = await heldByAnother(t, 'services/monitors/watchers/pr.ts')
  assert.equal(await takeLock(base, 's2', () => assert.fail('it waited for the lock')), null)
  assert.equal(await answers(), true)
  assert.equal(JSON.parse(readFileSync(`${base}.lock-holder`, 'utf8')).pid, child.pid)
})

test('a program that only got the old watcher’s pid is not stopped', async t => {
  const { base, answers } = await heldByAnother(t, 'something-else.ts')
  assert.equal(await takeLock(base, 's1', async () => {}, 0.05), null)
  assert.equal(await answers(), true)
})
