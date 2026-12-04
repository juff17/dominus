import assert from 'node:assert/strict'
import { test } from 'node:test'

import { contextWindow } from './models.ts'
import { contextPct } from './context.ts'

test('current models read 1M tokens, older ones 200K', () => {
  for (const m of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-4-8', 'claude-opus-4-6', 'claude-sonnet-4-6']) assert.equal(contextWindow(m), 1_000_000, m)
  for (const m of ['claude-haiku-4-5-20251001', 'claude-sonnet-4-5-20250929', 'claude-opus-4-5-20251101', 'claude-opus-4-1-20250805', 'claude-sonnet-4-20250514', 'claude-opus-4', 'claude-3-7-sonnet-20250219']) assert.equal(contextWindow(m), 200_000, m)
})

test('a model run with its 1M option, and one not known, read 1M', () => {
  assert.equal(contextWindow('claude-sonnet-4-5-20250929[1m]'), 1_000_000)
  assert.equal(contextWindow('claude-opus-6'), 1_000_000)
  assert.equal(contextWindow(''), 1_000_000)
})

test('the share is of the model’s window, and never past 100', () => {
  assert.equal(Math.round(contextPct(164_475, 'claude-opus-5-5')), 16)
  assert.equal(contextPct(100_000, 'claude-haiku-4-5'), 50)
  assert.equal(contextPct(3_000_000, 'claude-opus-5-5'), 100)
  assert.equal(contextPct(0, 'claude-opus-5-5'), 0)
})
