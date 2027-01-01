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
    assert.equal(blocks(`\`\`\`${'a'.repeat(60_000)}\``)[0]?.t, 'p')
    for (const marks of ['**a ', 'https://a(']) assert.ok(inline(marks.repeat(20_000 / marks.length)).length > 0)
  })
  assert.ok(ms < 1000, `${ms} ms`)
})

test('bold, italics and strikethrough hold the code and links inside them', () => {
  assert.deepEqual(inline('**Use `a*b` or [docs](https://x.test/a)** ~~not `c`~~'), [
    {
      t: 'b',
      c: [
        { t: 'text', v: 'Use ' },
        { t: 'code', v: 'a*b' },
        { t: 'text', v: ' or ' },
        { t: 'a', href: 'https://x.test/a', c: [{ t: 'text', v: 'docs' }] },
      ],
    },
    { t: 'text', v: ' ' },
    { t: 's', c: [{ t: 'text', v: 'not ' }, { t: 'code', v: 'c' }] },
  ])
})

test('a bare URL, one in angle brackets, a link with a title, code in a link and a linked badge are links', () => {
  const link = (href: string, ...c: object[]) => ({ t: 'a', href, c })
  const text = (v: string) => ({ t: 'text', v })
  assert.deepEqual(inline('See https://x.test/a_b_c. Or <https://x.test/d>'), [text('See '), link('https://x.test/a_b_c', text('https://x.test/a_b_c')), text('. Or '), link('https://x.test/d', text('https://x.test/d'))])
  assert.deepEqual(inline('[`run`](https://x.test/a "The run")'), [link('https://x.test/a', { t: 'code', v: 'run' })])
  assert.deepEqual(inline('[https://x.test](https://x.test)'), [link('https://x.test', text('https://x.test'))])
  assert.deepEqual(inline('[![build](https://x.test/b.svg)](https://x.test/ci)'), [link('https://x.test/ci', text('build'))])
})

test('a fence keeps what follows its language, closes only on its own marks, and inline marks open none', () => {
  assert.deepEqual(blocks('```suggestion:-0+0\nconst x = 1\n```\nafter'), [
    { t: 'code', lang: 'suggestion:-0+0', v: 'const x = 1' },
    { t: 'p', lines: [[{ t: 'text', v: 'after' }]] },
  ])
  assert.deepEqual(blocks('```ts title="a.ts"\nx\n```'), [{ t: 'code', lang: 'ts', v: 'x' }])
  assert.equal(blocks('```a`b\nx')[0]?.t, 'p')
  assert.deepEqual(blocks('````md\n```ts\nx\n```\n````'), [{ t: 'code', lang: 'md', v: '```ts\nx\n```' }])
})

test('a line of dashes, stars or underscores is a rule', () => {
  assert.deepEqual(
    blocks('a\n\n---\n* * *\n___\nb').map(b => b.t),
    ['p', 'hr', 'hr', 'hr', 'p'],
  )
})

test('a numbered list that carries on after a gap keeps its number', () => {
  const lists = blocks('1. one\n\n2. two\n3. three').flatMap(b => (b.t === 'list' ? listTree(b.items) : []))
  assert.deepEqual(lists.map(l => l.items[0].item.n), [undefined, 2])
})

test('a number too long for a list starts a paragraph, so an item’s number is never Infinity', () => {
  for (const long of ['1234567890', '9'.repeat(400)]) assert.deepEqual(blocks(`${long}. one`).map(b => b.t), ['p'], long)
  const [list] = blocks('1. \n\n999999999. two').slice(-1)
  assert.equal(list.t === 'list' && list.items[0].n, 999_999_999)
})

test('stars and underscores that hold no word side to side stay as written', () => {
  for (const said of ['2 ** 3 ** 4', 'my__dunder__name', 'call(**kwargs) then **opts)']) assert.deepEqual(inline(said), [{ t: 'text', v: said }])
})

test('a bare URL keeps the brackets it holds and leaves the ones around it', () => {
  const [, link, after] = inline('(https://x.test/Foo_(bar)) then')
  assert.deepEqual([link, after], [{ t: 'a', href: 'https://x.test/Foo_(bar)', c: [{ t: 'text', v: 'https://x.test/Foo_(bar)' }] }, { t: 'text', v: ') then' }])
})
