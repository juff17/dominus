import assert from 'node:assert/strict'
import { test } from 'node:test'

import { drawSheet, groupsOf } from './sheets.mjs'

const row = (n, o = {}) => ({ id: `P${n}`, n, w: 1440, h: 900, pad: 0, bytes: 40_000, board: { title: `State ${n}`, when: 'It happened.' }, ...o })
const ids = groups => groups.map(lines => lines.map(line => line.map(i => i.row.id)))

test('three windows share a line, and the order never changes', () => {
  assert.deepEqual(ids(groupsOf([1, 2, 3, 4].map(n => row(n)))), [[['P1', 'P2', 'P3'], ['P4']]])
})

test('a sheet that gets too tall or too heavy goes on in another', () => {
  assert.equal(groupsOf(Array.from({ length: 30 }, (_, i) => row(i + 1))).length, 2)
  assert.equal(groupsOf([row(1, { bytes: 800_000 }), row(2, { w: 4000, bytes: 800_000 })]).length, 2)
})

test('each panel keeps its caption, and radio groups don’t mix', () => {
  const html = '<x-dc><div class="ds-root is-tall"><input name="g"></div>\n</x-dc>'
  const sheet = drawSheet(groupsOf([row(2, { w: 400, h: 100, pad: 16 }), row(3, { w: 400, h: 100 })])[0], 'T', () => html)
  assert.match(sheet.text, /data-panel="P2".*2\. State 2.*It happened\..*name="g-2".*data-panel="P3".*name="g-3"/s)
  assert.deepEqual(sheet.spots.map(s => [s.id, s.width, s.height]), [['P2', 368, 68], ['P3', 400, 100]])
  assert.ok(sheet.spots[1].x > sheet.spots[0].x + 400)
})
