import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Running, budgetOf, fits, isHeavy, isWorking, nextStep } from './balance.ts'

const GB = 1024 ** 3
const budget = budgetOf(16, 32 * GB)
const calm = { agents: 2 * GB, free: 24 * GB, total: 32 * GB }
const tight = { agents: 23 * GB, free: 8 * GB, total: 32 * GB }
const NOW = 1_000_000
const running = (o: Partial<Running> = {}): Running => ({ id: 'a', startedAt: NOW - 40_000, cores: 6, recent: 6, memory: GB, seconds: 60, isHeavy: true, expected: null, pausedAt: null, pausedMs: 0, ...o })

test('the agents’ share is 85% of the processor and 80% of the memory', () => {
  assert.deepEqual(budgetOf(10, 100), { cores: 8.5, memory: 80 })
})

test('a command is heavy for the cores it keeps busy or the memory it holds, not for how long it runs', () => {
  assert.equal(isHeavy({ cores: 4, memory: 0, seconds: 5 }, budget), true)
  assert.equal(isHeavy({ cores: 4, memory: 0, seconds: 1 }, budget), false)
  assert.equal(isHeavy({ cores: 1, memory: 0, seconds: 900 }, budget), false)
  assert.equal(isHeavy({ cores: 0, memory: 2 * GB, seconds: 0 }, budget), true)
})

test('a heavy command starts when nothing heavy runs, even one larger than the whole budget', () => {
  assert.equal(fits({ cores: 99, memory: 99 * GB }, [], budget, calm, NOW), true)
  assert.equal(fits({ cores: 99, memory: 99 * GB }, [running({ isHeavy: false })], budget, calm, NOW), true)
})

test('a heavy command starts beside others only while their cores and memory leave room', () => {
  const beside = [running()]
  assert.equal(fits({ cores: 8, memory: GB }, beside, budget, calm, NOW), true)
  assert.equal(fits({ cores: 19, memory: GB }, beside, budget, calm, NOW), false)
  assert.equal(fits({ cores: 2, memory: 18 * GB }, beside, budget, calm, NOW), true)
  assert.equal(fits({ cores: 2, memory: 18 * GB }, [running({ memory: 5 * GB })], budget, calm, NOW), false)
  assert.equal(fits({ cores: 2, memory: 6 * GB }, beside, budget, { ...calm, free: 8 * GB }, NOW), false)
})

test('a command just started counts as what it is expected to cost, and later as what it uses', () => {
  const starting = running({ startedAt: NOW - 1000, cores: 0, recent: 0, memory: 0, isHeavy: false, expected: { cores: 17, memory: GB } })
  assert.equal(fits({ cores: 8, memory: 0 }, [starting], budget, calm, NOW), false)
  assert.equal(fits({ cores: 8, memory: 0 }, [{ ...starting, startedAt: NOW - 31_000 }], budget, calm, NOW), true)
})

test('a server left running after heavy work no longer holds others back', () => {
  assert.equal(isWorking(running({ recent: 0.1, memory: 0 }), budget, NOW), false)
  assert.equal(isWorking(running({ recent: 3, memory: 0 }), budget, NOW), true)
})

test('only short memory pauses a command: the newest heavy one, never the oldest', () => {
  const all = [running({ id: 'new', startedAt: NOW - 1000 }), running({ id: 'old', startedAt: NOW - 9000 }), running({ id: 'light', startedAt: NOW, isHeavy: false })]
  assert.deepEqual(nextStep(all, budget, calm, NOW), {})
  assert.deepEqual(nextStep(all, budget, tight, NOW), { pause: 'new' })
  assert.deepEqual(nextStep([all[1], all[2]], budget, tight, NOW), {})
  assert.deepEqual(nextStep(all, budget, { ...calm, free: GB }, NOW), { pause: 'new' })
})

test('the oldest paused command goes on first, once memory is back or nothing else heavy runs', () => {
  const paused = [running({ id: 'late', startedAt: NOW - 1000, pausedAt: NOW - 500 }), running({ id: 'early', startedAt: NOW - 2000, pausedAt: NOW - 500 })]
  const old = running({ id: 'old', startedAt: NOW - 9000 })
  assert.deepEqual(nextStep([old, ...paused], budget, calm, NOW), { resume: 'early' })
  assert.deepEqual(nextStep([old, ...paused], budget, { ...tight, agents: 20 * GB }, NOW), {})
  assert.deepEqual(nextStep(paused, budget, { ...tight, agents: 20 * GB }, NOW), { resume: 'early' })
})

test('a command is paused for a minute at most in all, so its own time limit isn’t used up', () => {
  const old = running({ id: 'old', startedAt: NOW - 9000 })
  const long = running({ id: 'long', startedAt: NOW - 1000, pausedAt: NOW - 20_000, pausedMs: 40_000 })
  assert.deepEqual(nextStep([old, long], budget, tight, NOW), { resume: 'long' })
  assert.deepEqual(nextStep([old, { ...long, pausedAt: null, pausedMs: 60_000 }], budget, tight, NOW), {})
})
