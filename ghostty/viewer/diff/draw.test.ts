import assert from 'node:assert/strict'
import { test } from 'node:test'

import { visible } from '../../tui/text.ts'
import { CHROME_ROWS, frame } from './draw.ts'
import { createState } from './effects.ts'

const files = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `f${i}.ts`, status: 'M', add: 1, del: 1 }))

test('a frame fills the pane: header, path, card, the list and the status row', () => {
  const s = Object.assign(createState(), { root: '/r/dot', branch: 'main', message: '', files: files(3) })
  const f = frame(s, 60, 20, 'HEADER')
  assert.equal(f.lines.length, 20)
  assert.equal(f.lines[0], 'HEADER')
  assert.match(f.lines[1], /\/r\/dot/)
  assert.ok(f.lines.slice(2).every(l => visible(l) <= 60))
  assert.match(f.lines.at(-1) ?? '', /1\/3/)
  assert.equal(f.shown.rows.length, f.shown.files.length)
})

test('the scroll follows the cursor and is handed back, not written', () => {
  const s = Object.assign(createState(), { root: '/r', message: '', files: files(40), cursor: 35, follow: true, scroll: 0 })
  const f = frame(s, 60, CHROME_ROWS + 10, '')
  assert.ok(f.scroll > 0)
  assert.equal(s.scroll, 0, 'frame changes nothing in the state')
})

test('a message takes the body and keeps the scroll', () => {
  const s = Object.assign(createState(), { message: 'Not a git repository', scroll: 4 })
  const f = frame(s, 60, 20, '')
  assert.ok(f.lines.some(l => l.includes('Not a git repository')))
  assert.equal(f.scroll, 4)
  assert.deepEqual(f.shown.rows, [])
})
