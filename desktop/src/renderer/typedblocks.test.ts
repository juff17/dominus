import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backspacesFor, remembered } from './typedblocks.ts'

const label = '[40 lines · api, web 12:03 #k3]'

test('a backspace right after a typed block takes the whole block, with its space', () => {
  assert.equal(backspacesFor(`❯ why ${label} `, [label]), label.length + 1)
  assert.equal(backspacesFor(`❯ why ${label}`, [label]), label.length)
})

test('a backspace anywhere else takes one character', () => {
  assert.equal(backspacesFor(`❯ ${label} and more`, [label]), 0)
  assert.equal(backspacesFor(`❯ ${label.slice(0, -1)}`, [label]), 0)
  assert.equal(backspacesFor(`❯ ${label} `, []), 0)
})

test('blocks are counted by character, not UTF-16 unit', () => {
  const wide = '[2 lines · 🐳 12:03 #k4]'
  assert.equal(backspacesFor(`❯ ${wide}`, [wide]), [...wide].length)
})

test('remembered keeps the newest blocks once each, trimmed', () => {
  assert.deepEqual(remembered(['[a]', '[b]'], ' [a] '), ['[b]', '[a]'])
  assert.deepEqual(remembered(['[a]'], '  '), ['[a]'])
  const many = Array.from({ length: 25 }, (_, i) => `[${i}]`).reduce<string[]>((b, t) => remembered(b, t), [])
  assert.equal(many.length, 20)
  assert.equal(many.at(-1), '[24]')
})
