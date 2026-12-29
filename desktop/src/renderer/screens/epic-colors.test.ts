import assert from 'node:assert/strict'
import { test } from 'node:test'

import { HUES } from '../../palette.ts'
import { epicColors } from './epic-colors.ts'

const on = (...names: string[]) => epicColors(names.map(parent => ({ parent })))

test('epics on one board get colors that differ, as long as there are enough', () => {
  const names = HUES.map((_, i) => `Epic ${i}`)
  assert.deepEqual([...on(...names).values()].sort(), [...HUES].sort())
})

test('with more epics than colors, each still gets one', () => {
  const colors = on(...Array.from({ length: HUES.length * 2 + 1 }, (_, i) => `Epic ${i}`))
  assert.equal(colors.size, HUES.length * 2 + 1)
  for (const color of colors.values()) assert.ok(HUES.includes(color), color)
})

test('an epic’s color doesn’t depend on the order of the tickets, and a ticket without one gets none', () => {
  assert.deepEqual([...on('Billing', 'Webhooks', 'Billing')], [...on('Webhooks', 'Billing')])
  assert.equal(epicColors([{}, { parent: '' }]).size, 0)
})
