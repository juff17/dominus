import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fc, holds, runs } from '../../tests/property.ts'
import { LockHeld, type Release, lock, lockSync } from './lock.ts'

const quiet = { warn: () => {} }
const STALE_MS = 60_000

function inFolder<T>(use: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'lock-property-'))
  const clean = () => rmSync(dir, { recursive: true, force: true })
  const out = use(dir)
  if (out instanceof Promise) return out.finally(clean) as T
  clean()
  return out
}

function tryLock(path: string): Release | null {
  for (let tries = 0; tries < 2; tries++) {
    try {
      return lockSync(path, { staleMs: STALE_MS, timeoutMs: 0, log: quiet })
    } catch (err) {
      if (!(err instanceof LockHeld)) throw err
    }
  }
  return null
}

const CLOCK_TICK_MS = 10
const nextTick = () => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, CLOCK_TICK_MS)

const step = fc.oneof(
  { weight: 3, arbitrary: fc.record({ do: fc.constant('take' as const) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('release' as const), taker: fc.nat(2) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('go stale' as const) }) },
)

holds('whatever takers, releases and dead holders do, one taker holds the lock, and only its own release frees it', fc.property(fc.array(step, { maxLength: 12, size: 'max' }), steps =>
  inFolder(dir => {
    const path = join(dir, 'a.lock')
    const takers: Release[] = []
    let holder: number | null = null
    let isStale = false
    for (const s of steps) {
      if (s.do === 'take') {
        const release = tryLock(path)
        assert.equal(release !== null, holder === null || isStale, 'a taker gets the lock only when it is free or stale')
        if (release) {
          holder = takers.push(release) - 1
          isStale = false
        }
      } else if (s.do === 'release') {
        takers[s.taker]?.()
        if (s.taker === holder) holder = null
      } else if (holder !== null) {
        const then = (Date.now() - 2 * STALE_MS) / 1000
        utimesSync(path, then, then)
        nextTick()
        isStale = true
      }
      assert.deepEqual(readdirSync(dir), holder === null ? [] : ['a.lock'])
    }
  }),
), runs(60))

holds('takers that wait at the same time never hold the lock together', fc.asyncProperty(fc.array(fc.nat(3), { minLength: 2, maxLength: 5 }), turns =>
  inFolder(async dir => {
    const path = join(dir, 'a.lock')
    let inside = 0
    const use = async (waits: number) => {
      const release = await lock(path, { staleMs: STALE_MS, waitMs: 1, log: quiet })
      assert.equal(++inside, 1, 'two takers hold the lock')
      for (let i = 0; i < waits; i++) await new Promise(resolve => setImmediate(resolve))
      inside--
      release()
    }
    await Promise.all(turns.map(use))
    assert.deepEqual(readdirSync(dir), [])
  }),
), runs(20))
