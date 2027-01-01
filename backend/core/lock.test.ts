import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { LockHeld, breakStale, lock, lockSync, withLock, withLockSync } from './lock.ts'

const quiet = { warn: () => {} }
const dir = () => mkdtempSync(join(tmpdir(), 'lock-test-'))
const age = (path: string, ms: number) => {
  const then = (Date.now() - ms) / 1000
  utimesSync(path, then, then)
}

const bornIn = (root: string): number => statSync(mkdtempSync(join(root, 'probe-'))).birthtimeMs
async function newBirthtime(root: string): Promise<void> {
  const born = bornIn(root)
  for (const end = Date.now() + 5000; bornIn(root) === born; ) {
    if (Date.now() > end) assert.fail('this disk gives every folder the same birth time')
    await new Promise(setImmediate)
  }
}

test('a lock is held until released, and a second taker waits at most its timeout', () => {
  const path = join(dir(), 'a.lock')
  const release = lockSync(path, { staleMs: 5000, log: quiet })
  assert.ok(existsSync(path))
  assert.throws(() => lockSync(path, { staleMs: 5000, timeoutMs: 30, waitMs: 5, log: quiet }), LockHeld)
  release()
  assert.ok(!existsSync(path))
  lockSync(path, { staleMs: 5000, log: quiet })()
})

test('a lock older than staleMs is taken over, and nothing is left beside it', () => {
  const root = dir()
  const path = join(root, 'a.lock')
  mkdirSync(path)
  age(path, 10_000)
  const warned: string[] = []
  const release = lockSync(path, { staleMs: 5000, timeoutMs: 100, log: { warn: m => void warned.push(m) } })
  assert.deepEqual(warned, ['stale lock removed'])
  release()
  assert.deepEqual(readdirSync(root), [])
})

test('withLockSync releases the lock when fn throws', () => {
  const path = join(dir(), 'a.lock')
  assert.throws(() =>
    withLockSync(path, { staleMs: 5000, log: quiet }, () => {
      throw new Error('boom')
    }),
  )
  assert.ok(!existsSync(path))
})

test('the async lock waits for a holder that lets go', async () => {
  const path = join(dir(), 'a.lock')
  const first = await lock(path, { staleMs: 5000, log: quiet })
  const second = lock(path, { staleMs: 5000, timeoutMs: 2000, waitMs: 5, log: quiet })
  first()
  const release = await second
  assert.ok(existsSync(path))
  release()
})

test('the async lock rejects with LockHeld once its timeout passes', async () => {
  const path = join(dir(), 'a.lock')
  const held = await lock(path, { staleMs: 5000, log: quiet })
  await assert.rejects(lock(path, { staleMs: 5000, timeoutMs: 30, waitMs: 5, log: quiet }), LockHeld)
  held()
})

test('a holder that died is waited out by default, not reported held', () => {
  const path = join(dir(), 'a.lock')
  mkdirSync(path)
  age(path, 150)
  lockSync(path, { staleMs: 200, waitMs: 5, log: quiet })()
})

test('a live lock moved aside by mistake is given back', () => {
  const root = dir()
  const path = join(root, 'a.lock')
  mkdirSync(path)
  const live = statSync(path).ino
  const warned: string[] = []
  breakStale(path, 5000, { warn: m => void warned.push(m) }, { ino: live + 1, birthtimeMs: 0, mtimeMs: Date.now() - 10_000 })
  assert.deepEqual(warned, [])
  assert.equal(statSync(path).ino, live)
  assert.deepEqual(readdirSync(root), ['a.lock'])
})

test('a live lock with the number of the stale one is given back, because it was made later', () => {
  const root = dir()
  const path = join(root, 'a.lock')
  mkdirSync(path)
  const { ino, birthtimeMs } = statSync(path)
  breakStale(path, 5000, quiet, { ino, birthtimeMs: birthtimeMs - 50, mtimeMs: Date.now() - 10_000 })
  assert.deepEqual(readdirSync(root), ['a.lock'])
})

test('a live lock aside never goes back over one a third process took meanwhile', () => {
  const root = dir()
  const path = join(root, 'a.lock')
  const second = lockSync(path, { staleMs: 5000, log: quiet })
  let third = 0
  const warned: string[] = []
  const log = { warn: (m: string) => void warned.push(m) }
  breakStale(path, 5000, log, { ino: statSync(path).ino + 1, birthtimeMs: 0, mtimeMs: Date.now() - 10_000 }, () => {
    mkdirSync(path)
    third = statSync(path).ino
  })
  assert.deepEqual(warned, ['lock lost'])
  assert.equal(statSync(path).ino, third)
  assert.deepEqual(readdirSync(root), ['a.lock'])
  second()
  assert.equal(statSync(path).ino, third, 'the second holder let go of its own lock only')
})

test('a holder whose stale lock was taken over leaves the new one alone, which only a disk that reuses folder numbers, such as ext4, can break', async () => {
  const root = dir()
  const path = join(root, 'a.lock')
  const first = lockSync(path, { staleMs: 5000, log: quiet })
  await newBirthtime(root)
  age(path, 10_000)
  const second = lockSync(path, { staleMs: 5000, timeoutMs: 100, log: quiet })
  first()
  assert.ok(existsSync(path), 'the first holder removed the second one’s lock')
  second()
  assert.ok(!existsSync(path))
})

test('a lock kept fresh stays its holder’s past the time it would go stale, and ends with the work', async () => {
  const path = join(dir(), 'a.lock')
  const heldBy = (ms: number) => withLock(path, { staleMs: 5000, timeoutMs: ms, waitMs: 5, log: quiet }, async () => 'taken')
  await withLock(path, { staleMs: 5000, log: quiet }, async keep => {
    age(path, 10_000)
    keep()
    await assert.rejects(heldBy(30), LockHeld)
    age(path, 10_000)
    assert.equal(await heldBy(30), 'taken', 'one nobody keeps fresh is taken over')
  })
  await assert.rejects(withLock(path, { staleMs: 5000, log: quiet }, () => Promise.reject(new Error('no'))), /no/)
  assert.ok(!existsSync(path))
})
