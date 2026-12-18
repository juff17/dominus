import assert from 'node:assert/strict'
import { test } from 'node:test'

import { neighboursOf, stepOf } from './draft-paging.ts'

const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]

test('neighboursOf finds the drafts on each side', () => {
  assert.deepEqual(neighboursOf(list, 'b'), { prev: { id: 'a' }, next: { id: 'c' } })
  assert.deepEqual(neighboursOf(list, 'a'), { prev: undefined, next: { id: 'b' } })
  assert.deepEqual(neighboursOf(list, 'c'), { prev: { id: 'b' }, next: undefined })
  assert.deepEqual(neighboursOf(list, 'x'), {})
})

const on = (matches: string | null) => ({ closest: (s: string) => (matches && s.includes(matches) ? {} : null) })
const key = (k: string, o: Partial<Parameters<typeof stepOf>[0]> = {}) => ({ key: k, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, defaultPrevented: false, target: on(null) as unknown as EventTarget, ...o })

test('stepOf maps the plain arrow keys', () => {
  assert.equal(stepOf(key('ArrowLeft')), -1)
  assert.equal(stepOf(key('ArrowRight')), 1)
  assert.equal(stepOf(key('ArrowUp')), null)
  assert.equal(stepOf(key('Enter')), null)
})

test('stepOf ignores arrows with a modifier or already handled', () => {
  for (const mod of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey', 'defaultPrevented'] as const) assert.equal(stepOf(key('ArrowRight', { [mod]: true })), null, mod)
})

test('stepOf leaves arrows to text fields and open lists', () => {
  for (const sel of ['input', 'textarea', 'select', 'contenteditable', 'listbox', 'menu', 'combobox']) assert.equal(stepOf(key('ArrowLeft', { target: on(sel) as unknown as EventTarget })), null, sel)
  assert.equal(stepOf(key('ArrowLeft', { target: null })), -1)
})
