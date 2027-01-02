import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isAfter, isJustNow, steadyClock } from './steady.ts'

function bench() {
  const at = { wall: 1_000_000, awake: 50 }
  const clock = steadyClock(() => at.wall, () => at.awake)
  const pass = (ms: number) => {
    at.wall += ms
    at.awake += ms
  }
  return { at, clock, pass }
}

test('it reads as the computer’s clock does until that is set back, and then goes on from where it was', () => {
  const { at, clock, pass } = bench()
  pass(5000)
  assert.equal(clock(), 1_005_000)
  at.wall -= 3_600_000
  assert.equal(clock(), 1_005_000)
  pass(7000)
  assert.equal(clock(), 1_012_000)
  at.wall -= 60_000
  pass(1000)
  assert.equal(clock(), 1_013_000)
})

test('time asleep counts, though the other clock stands still then, so what waited is due at once on waking', () => {
  const { at, clock, pass } = bench()
  at.wall += 8 * 3_600_000
  assert.equal(clock(), 1_000_000 + 8 * 3_600_000)
  at.wall -= 3_600_000
  pass(1000)
  assert.equal(clock(), 1_000_000 + 8 * 3_600_000 + 1000)
})

test('something is just now within its time, and no longer once the clock was set back behind it', () => {
  const at = 10_000_000
  assert.deepEqual([at, at + 29_999, at + 30_000, at - 3_600_000].map(now => isJustNow(at, 30_000, now)), [true, true, false, false])
})

test('of two saved times the later one is after, but one still to come is from before the clock was set back', () => {
  const now = 10_000_000
  const ahead = now + 3_600_000
  const cases: [number, number, boolean][] = [[now - 1, now - 2, true], [now - 2, now - 1, false], [now - 1, now - 1, false], [now + 900, now - 1, true], [now - 1, ahead, true], [ahead, now - 1, false], [ahead + 1, ahead, true], [ahead, 0, true], [0, ahead, false]]
  assert.deepEqual(cases.map(([a, b]) => isAfter(a, b, now)), cases.map(c => c[2]))
})
