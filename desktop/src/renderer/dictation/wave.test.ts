import assert from 'node:assert/strict'
import { test } from 'node:test'
import { levelsOf, wavePath } from './wave.ts'

const tone = (size: number, n = 1600): Int16Array => Int16Array.from({ length: n }, (_, i) => Math.round(Math.sin(i / 5) * size))

test('silence is flat, and louder speech is taller, up to the top', () => {
  assert.deepEqual(levelsOf(new Int16Array(1600)), [0, 0])
  const [soft] = levelsOf(tone(500))
  const [loud] = levelsOf(tone(5000))
  assert.ok(soft > 0 && loud > soft && loud < 1, `${soft} ${loud}`)
  assert.deepEqual(levelsOf(tone(32_000)), [1, 1])
})

test('each batch gives the sound of its first and its second half', () => {
  const half = new Int16Array(1600)
  half.set(tone(5000, 800), 800)
  const [first, second] = levelsOf(half)
  assert.equal(first, 0)
  assert.ok(second > 0)
  assert.deepEqual(levelsOf(new Int16Array(0)), [0, 0])
})

test('the newest sound is at the right end, and what came before it is dots', () => {
  const bars = wavePath([1]).split('M').slice(1)
  assert.equal(bars.length, 160)
  assert.equal(bars[0], '4 13v0.01')
  assert.equal(bars[159], '1276 2v22')
})
