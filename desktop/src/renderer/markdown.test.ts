import assert from 'node:assert/strict'
import { test } from 'node:test'

import { blocks, inline, listTree } from './markdown.ts'
import { cpuMs } from '../../../tests/cpu.ts'

test('inline: code, bold, italics, http links and images, and escapes kept literal', () => {
  assert.deepEqual(inline('Use `a*b*c` with **bold** and *it*, see [docs](https://x.test/a)'), [
    { t: 'text', v: 'Use ' },
    { t: 'code', v: 'a*b*c' },
    { t: 'text', v: ' with ' },
    { t: 'b', c: [{ t: 'text', v: 'bold' }] },
    { t: 'text', v: ' and ' },
    { t: 'i', c: [{ t: 'text', v: 'it' }] },
    { t: 'text', v: ', see ' },
    { t: 'a', href: 'https://x.test/a', c: [{ t: 'text', v: 'docs' }] },
  ])
  assert.deepEqual(inline('\\*not\\* a [link](dominus://x) [Image #2] ![shot](/i/a.png)'), [
    { t: 'text', v: '*not* a [link](dominus://x) ' },
    { t: 'img', ref: '#2', alt: 'Image #2' },
    { t: 'text', v: ' ' },
    { t: 'img', ref: '/i/a.png', alt: 'shot' },
  ])
  assert.deepEqual(inline('snake_case_name and 2*3*4'), [{ t: 'text', v: 'snake_case_name and 2*3*4' }])
})

test('blocks: headings, paragraphs with their line breaks, lists, code and tables', () => {
  const md = ['## User Story', '', 'As a user,', 'I want it.', '- one', '  - nested', '1. first', '```ts', 'const x = 1', '```', '| A | B |', '|---|---|', '| `a` | b |'].join('\n')
  const b = blocks(md)
  assert.deepEqual(
    b.map(x => x.t),
    ['h', 'p', 'list', 'code', 'table'],
  )
  assert.deepEqual(b[1], { t: 'p', lines: [[{ t: 'text', v: 'As a user,' }], [{ t: 'text', v: 'I want it.' }]] })
  assert.deepEqual(b[3], { t: 'code', lang: 'ts', v: 'const x = 1' })
  assert.deepEqual(b[4], { t: 'table', head: [[{ t: 'text', v: 'A' }], [{ t: 'text', v: 'B' }]], rows: [[[{ t: 'code', v: 'a' }], [{ t: 'text', v: 'b' }]]] })
  const lists = b[2].t === 'list' ? listTree(b[2].items) : []
  assert.equal(lists.length, 2)
  assert.deepEqual([lists[0].ordered, lists[0].items[0].sub[0].items[0].item.c], [false, [{ t: 'text', v: 'nested' }]])
  assert.equal(lists[1].ordered, true)
})

test('a checklist item stays the text [ ], as Jira shows it once filed', () => {
  const b = blocks('- [ ] it works')
  assert.deepEqual(b, [{ t: 'list', items: [{ depth: 0, ordered: false, c: [{ t: 'text', v: '[ ] it works' }] }] }])
})

test('an unclosed fence runs to the end, and a table with no rule has no header', () => {
  assert.deepEqual(blocks('```\nx'), [{ t: 'code', lang: '', v: 'x' }])
  assert.deepEqual(blocks('| a |'), [{ t: 'table', head: null, rows: [[[{ t: 'text', v: 'a' }]]] }])
})

test('an indented line under a bullet continues it, bold and all; an unindented one starts a paragraph', () => {
  const b = blocks('- **Two\n  words.** More\n  text.\n- next\nafter')
  assert.deepEqual(b, [
    {
      t: 'list',
      items: [
        { depth: 0, ordered: false, c: [{ t: 'b', c: [{ t: 'text', v: 'Two words.' }] }, { t: 'text', v: ' More text.' }] },
        { depth: 0, ordered: false, c: [{ t: 'text', v: 'next' }] },
      ],
    },
    { t: 'p', lines: [[{ t: 'text', v: 'after' }]] },
  ])
})

test('text holding the characters it marks its own places with never shows undefined', () => {
  assert.deepEqual(inline('a \uE0009\uE001 b'), [{ t: 'text', v: 'a 9 b' }])
})

test('a very long line of marks, a list item of many lines and a run of spaces are read at once', () => {
  const ms = cpuMs(() => {
    assert.equal(inline('_ ** '.repeat(12_000)).length, 1)
    assert.equal(blocks(`- a\n${'  __b__ c\n'.repeat(6000)}`)[0]?.t, 'list')
    assert.equal(blocks(`| a |\n${' '.repeat(50_000)}x`)[0]?.t, 'table')
    assert.equal(blocks(`\`\`\`${' '.repeat(60_000)}- x`)[0]?.t, 'p')
    for (const mark of ['#', '-', '1.']) assert.equal(blocks(`${mark}${' '.repeat(60_000)}x\u2028y`)[0]?.t, 'p')
  })
  assert.ok(ms < 1000, `${ms} ms`)
})
