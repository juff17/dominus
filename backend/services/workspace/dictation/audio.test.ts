import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SAMPLE_RATE, bytesIn, clippedIn, quietestCut, samplesOf, secondsOf } from './audio.ts'

const pcm = (samples: number[]): Buffer => {
  const b = Buffer.alloc(samples.length * 2)
  samples.forEach((s, i) => b.writeInt16LE(s, i * 2))
  return b
}

test('samples are read from any byte offset, after the silent lead-in', () => {
  const odd = Buffer.concat([Buffer.from([7]), pcm([16_384, -32_768])]).subarray(1)
  assert.deepEqual([...samplesOf(odd, 2)], [0, 0, 0.5, -1])
})

test('seconds and bytes agree', () => {
  assert.equal(bytesIn(1), SAMPLE_RATE * 2)
  assert.equal(secondsOf(bytesIn(2.5)), 2.5)
})

test('only full-scale samples count as clipped', () => {
  assert.equal(clippedIn(pcm([32_767, -32_768, 32_000, 0])), 2)
})

test('the cut lands in the pause, on a whole sample', () => {
  const loud = (s: number) => Array.from({ length: SAMPLE_RATE * s }, (_, i) => (i % 2 ? 8000 : -8000))
  const quiet = Array.from({ length: SAMPLE_RATE / 2 }, () => 0)
  const clip = pcm([...loud(3), ...quiet, ...loud(3)])
  const cut = quietestCut(clip, bytesIn(1), bytesIn(6))
  assert.equal(cut % 2, 0)
  assert.ok(secondsOf(cut) > 3 && secondsOf(cut) < 3.5, `cut at ${secondsOf(cut)}`)
})
