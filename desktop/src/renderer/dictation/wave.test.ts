import assert from 'node:assert/strict'
import { test } from 'node:test'
import { STILL, levelOf, offsetAt, wavePath, withBar } from './wave.ts'

const tone = (size: number, n = 800): Int16Array => Int16Array.from({ length: n }, (_, i) => Math.round(Math.sin(i / 5) * size))

test('silence is flat, and louder speech is taller, up to the top', () => {
  assert.equal(levelOf(new Int16Array(800)), 0)
  assert.equal(levelOf(new Int16Array(0)), 0)
  const [soft, loud] = [levelOf(tone(500)), levelOf(tone(5000))]
  assert.ok(soft > 0 && loud > soft && loud < 1, `${soft} ${loud}`)
  assert.equal(levelOf(tone(32_000)), 1)
})

test('each new bar starts past the edge, and the bars on screen stay where they were', () => {
  const first = withBar(STILL, 1000)
  assert.equal(offsetAt(first, 1000), 8)
  assert.equal(offsetAt(first, 1075), 4)
  const second = withBar(first, 1075)
  assert.equal(offsetAt(second, 1075) - 8, offsetAt(first, 1075))
  assert.equal(offsetAt(second, 9000), 0)
})

test('the wave never stops or jumps when bars come unevenly', () => {
  let glide = STILL
  let bars = 0
  let was = 0
  for (let now = 1000; now < 4000; now += 5) {
    if ((now - 1000) % 100 === 0 || (now - 1000) % 100 === 70) {
      glide = withBar(glide, now)
      bars++
    }
    const moved = bars * 8 - offsetAt(glide, now)
    if (now > 2000) assert.ok(moved - was > 0.4 && moved - was < 1.3, `${moved - was} at ${now}`)
    was = moved
  }
})

test('the newest sound is at the right end, and what came before it is dots', () => {
  const bars = wavePath([1]).split('M').slice(1)
  assert.equal(bars.length, 160)
  assert.equal(bars[0], '4 13v0.01')
  assert.equal(bars[159], '1276 2v22')
})
