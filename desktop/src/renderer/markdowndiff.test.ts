import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Inline } from './markdown.ts'
import { type MarkedBlock, diffMarkdown } from './markdowndiff.ts'

const textOf = (c: Inline[]): string => c.map(x => (x.t === 'text' || x.t === 'code' ? x.v : x.t === 'img' ? x.alt : textOf(x.c))).join('')
const SIGN = { add: '+', del: '-' }
const lineOf = (text: string, mark?: 'add' | 'del'): string => (mark ? SIGN[mark] : ' ') + text
const show = (b: MarkedBlock): string[] =>
  b.t === 'list' ? b.items.map(i => lineOf(textOf(i.c), i.mark)) : b.t === 'table' ? b.rows.map(r => lineOf(r.cells.map(textOf).join('|'), r.mark)) : [lineOf(b.t === 'hr' ? '---' : b.t === 'code' || b.t === 'quote' ? b.v : b.t === 'p' ? b.lines.map(textOf).join('/') : textOf(b.c), b.mark)]

test('a text against itself has no marks and keeps its blocks apart', () => {
  const md = '## A\n\npara\n\n1. one\n\n1. again\n\n| h |\n|---|\n| x |'
  const d = diffMarkdown(md, md)
  assert.deepEqual([d.added, d.removed], [0, 0])
  assert.deepEqual(d.blocks.map(show), [[' A'], [' para'], [' one'], [' again'], [' h', ' x']])
})

test('changed lines, list items and table rows show the old one above the new one, in place', () => {
  const d = diffMarkdown('## A\n\nold text\n\n- one\n- two\n- three\n\n| h |\n|---|\n| x |\n| y |', '## A\n\nnew text\n\n- one\n- two and more\n- three\n\n| h |\n|---|\n| y |\n| z |')
  assert.deepEqual(d.blocks.map(show), [[' A'], ['-old text'], ['+new text'], [' one', '-two', '+two and more', ' three'], [' h', '-x', ' y', '+z']])
  assert.deepEqual([d.added, d.removed], [3, 3])
})

test('a change at either end of a list or table stays in it when the text beside it changes too', () => {
  const d = diffMarkdown('| h |\n|---|\n| x |\n\nold\n\n- one\n- two', '| h |\n|---|\n| x |\n| y |\n\nnew\n\n- uno\n- two')
  assert.deepEqual(d.blocks.map(show), [[' h', ' x', '+y'], ['-old'], ['+new'], ['-one', '+uno', ' two']])
})

test('a repeated line that was added or removed is counted', () => {
  assert.equal(diffMarkdown('- a\n- b', '- a\n- b\n- a').added, 1)
  assert.equal(diffMarkdown('- a\n- b\n- a', '- a\n- b').removed, 1)
})

test('from or to an empty text, everything is added or removed', () => {
  assert.deepEqual(diffMarkdown('', '## A\n\n- one').blocks.map(show), [['+A'], ['+one']])
  assert.deepEqual(diffMarkdown('## A\n\n- one', '').blocks.map(show), [['-A'], ['-one']])
})

test('an item that moved a level, or from bullets to numbers, is a change', () => {
  assert.deepEqual(diffMarkdown('- a\n- b', '- a\n  - b').blocks.map(show), [[' a', '-b', '+b']])
  assert.equal(diffMarkdown('- a', '1. a').added, 1)
})
