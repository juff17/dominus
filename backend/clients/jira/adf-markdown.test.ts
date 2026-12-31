import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blocks } from '../../../desktop/src/renderer/markdown.ts'
import { adfMarkdown } from './adf-markdown.ts'
import { cpuMs } from '../../../tests/cpu.ts'

const text = (v: string, ...marks: unknown[]) => ({ type: 'text', text: v, ...(marks.length ? { marks } : {}) })
const p = (...content: unknown[]) => ({ type: 'paragraph', content })
const li = (...content: unknown[]) => ({ type: 'listItem', content })
const doc = (...content: unknown[]) => ({ type: 'doc', content })

test('headings, marks and links read as Markdown', () => {
  const d = doc({ type: 'heading', attrs: { level: 2 }, content: [text('Requirements')] }, p(text('Use '), text('POST /v1', { type: 'code' }), text(' and '), text('never ', { type: 'strong' }), text('GET', { type: 'link', attrs: { href: 'https://acme.test/get' } })))
  assert.equal(adfMarkdown(d), '## Requirements\n\nUse `POST /v1` and **never** [GET](https://acme.test/get)')
})

test('lists nest, number from their start, and hold checkboxes typed or real', () => {
  const nested = doc({ type: 'bulletList', content: [li(p(text('one')), { type: 'orderedList', attrs: { order: 3 }, content: [li(p(text('three')))] }), li(p(text('[ ] typed box')))] })
  assert.equal(adfMarkdown(nested), '- one\n  3. three\n- [ ] typed box')
  const tasks = doc({ type: 'taskList', content: [{ type: 'taskItem', attrs: { state: 'DONE' }, content: [text('done')] }, { type: 'taskItem', attrs: { state: 'TODO' }, content: [text('not yet')] }] })
  assert.equal(adfMarkdown(tasks), '- [x] done\n- [ ] not yet')
})

test('plain text that looks like Markdown stays plain', () => {
  const said = ['# not a heading', '- not a list', '1. not numbered', '> not a quote', 'snake_case_name and *stars* and `ticks`', '| not a table |']
  for (const v of said) {
    const [b, ...more] = blocks(adfMarkdown(doc(p(text(v)))))
    assert.equal(more.length, 0, v)
    assert.deepEqual(b, { t: 'p', lines: [[{ t: 'text', v }]] })
  }
})

test('a link that is not a web address is only its words', () => {
  assert.equal(adfMarkdown(doc(p(text('run', { type: 'link', attrs: { href: 'javascript:alert(1)' } })))), 'run')
  assert.equal(adfMarkdown(doc(p({ type: 'inlineCard', attrs: { url: 'file:///etc/passwd' } }))), 'file:///etc/passwd')
})

test('code, quotes, tables, panels and pictures', () => {
  const cell = (type: string, v: string) => ({ type, content: [p(text(v))] })
  const d = doc(
    { type: 'codeBlock', attrs: { language: 'ts' }, content: [text('const a = 1')] },
    { type: 'panel', content: [p(text('careful')), p(text('really'))] },
    { type: 'table', content: [{ type: 'tableRow', content: [cell('tableHeader', 'Key'), cell('tableHeader', 'Value')] }, { type: 'tableRow', content: [cell('tableCell', 'a|b'), cell('tableCell', '2')] }] },
    { type: 'mediaSingle', content: [{ type: 'media', attrs: { alt: 'shot.png' } }] },
  )
  const shown = blocks(adfMarkdown(d))
  assert.deepEqual(shown.map(b => b.t), ['code', 'quote', 'table', 'p'])
  assert.equal(adfMarkdown(doc(d.content[0])), '```ts\nconst a = 1\n```')
  assert.equal(adfMarkdown(doc(d.content[1])), '> careful\n>\n> really')
  assert.equal(adfMarkdown(doc(d.content[3])), '*shot.png, shown in Jira*')
  assert.deepEqual(shown[2], { t: 'table', head: [[{ t: 'text', v: 'Key' }], [{ t: 'text', v: 'Value' }]], rows: [[[{ t: 'text', v: 'a|b' }], [{ t: 'text', v: '2' }]]] })
})

test('no description is empty, and plain text is kept', () => {
  assert.equal(adfMarkdown(null), '')
  assert.equal(adfMarkdown('  plain  '), 'plain')
})

test('an attribute of a type Jira never sends is left out', () => {
  const odd = { toString: 1 }
  const doc = { content: [{ type: 'orderedList', attrs: { order: [odd] }, content: [{ type: 'listItem', content: [{ type: 'text', text: 'a' }] }] }, { type: 'heading', attrs: { level: odd }, content: [{ type: 'text', text: 'b' }] }, { type: 'paragraph', content: [{ type: 'date', attrs: { timestamp: odd } }, { type: 'text', text: 'c' }] }] }
  assert.equal(adfMarkdown(doc), '1. a\n\n# b\n\nc')
})

test('a code block and a table cell of blank space are read at once', () => {
  let code = ''
  let table = ''
  const ms = cpuMs(() => {
    code = adfMarkdown({ content: [{ type: 'codeBlock', content: [{ type: 'text', text: '\n '.repeat(30_000) }] }, { type: 'codeBlock', content: [{ type: 'text', text: '\r'.repeat(60_000) }] }] })
    table = adfMarkdown({ content: [{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: `a${'\t'.repeat(60_000)}b` }] }] }] }] }] })
  })
  assert.ok(ms < 1000, `${ms} ms`)
  assert.deepEqual([code.length > 90_000, /^\| a\s+b \|/.test(table)], [true, true])
})
