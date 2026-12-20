import assert from 'node:assert/strict'
import { test } from 'node:test'

import { TEXT, type TextNode, fill, lookup, t, text } from './text.ts'

test('t gives the string at a path, filled from the values passed', () => {
  assert.equal(t('tray.act.dismissed'), 'Dismissed')
  assert.equal(t('settings.editor.noFile', { file: '/x/.env' }), '/x/.env isn’t there, so there is nothing to open.')
})

test('t picks one or other by n', () => {
  assert.equal(t('monitors.notes.starting', { n: 1 }), 'Starting a monitor…')
  assert.equal(t('monitors.notes.starting', { n: 0 }), 'Starting 0 monitors…')
  assert.equal(t('monitors.notes.starting', { n: 3 }), 'Starting 3 monitors…')
})

test('a path not in the file draws as the path, and a part as {}', () => {
  assert.equal(t('no.such.words'), 'no.such.words')
  assert.equal(t('shell'), 'shell')
  assert.deepEqual(text('no.such.part'), {})
  assert.deepEqual(text('shell.attachFailed'), {})
  assert.equal(lookup('shell.attachFailed.more'), undefined)
})

test('fill leaves a name it has no value for as written', () => {
  assert.equal(fill('{a} and {b}', { a: 1 }), '1 and {b}')
  assert.equal(fill('{n} of {n}', { n: 0 }), '0 of 0')
})

test('every apostrophe in text.json is a curly one', () => {
  const straight = (v: TextNode, path: string): string[] => {
    if (typeof v === 'string') return /[\p{L}}]'\p{L}/u.test(v) ? [`${path}: ${v}`] : []
    return typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => straight(x, path ? `${path}.${k}` : k)) : []
  }
  assert.deepEqual(straight(TEXT, ''), [])
})
