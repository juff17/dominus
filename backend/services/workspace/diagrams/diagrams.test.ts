import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { type Diagram, askClose, closeName, closesDir, pictureId, sourceOf, withoutDiagram } from './diagrams.ts'

const d = (name: string) => ({ title: name, file: `/c/panes/${name}.png`, width: 1, height: 1 })

test('a closed diagram leaves the list, the one showing stays current, and the rest of the file is kept', () => {
  const state = { session: 's1', diagrams: [d('a'), d('b'), d('c')], current: 2 }
  assert.equal(pictureId(d('b')), 'b')
  assert.deepEqual(withoutDiagram(state, 'a'), { session: 's1', diagrams: [d('b'), d('c')], current: 1 })
  assert.deepEqual(withoutDiagram(state, 'c'), { session: 's1', diagrams: [d('a'), d('b')], current: 1 })
  assert.deepEqual(withoutDiagram({ diagrams: [d('a')], current: 0 }, 'a'), { diagrams: [], current: 0 })
  assert.equal(withoutDiagram(state, 'nope'), undefined)
})

test('a diagram gives its source only when the pane wrote a kind it knows and some text', () => {
  const drawn = (kind: string, source: string): Diagram => Object.assign(d('a'), { kind, source })
  assert.deepEqual(sourceOf(drawn('mermaid', 'flowchart TD')), { kind: 'mermaid', source: 'flowchart TD' })
  assert.deepEqual(sourceOf(drawn('svg', '<svg/>')), { kind: 'svg', source: '<svg/>' })
  assert.equal(sourceOf(d('a')), undefined)
  assert.equal(sourceOf(drawn('png', 'x')), undefined)
  assert.equal(sourceOf(drawn('svg', '  ')), undefined)
})

test('a close request is named without a slash or dot, and never written through a linked .closed folder', t => {
  const why = 'A close request wrote through a link or used a name with a slash or dot. Agents can write the panes folder, so encode the id and refuse a linked .closed folder.'
  assert.doesNotMatch(closeName('../a.b/c'), /[/.]/, why)
  const dir = mkdtempSync(join(tmpdir(), 'diagram-closes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pane = join(dir, 'tabs-1.json')
  const elsewhere = join(dir, 'elsewhere')
  mkdirSync(elsewhere)
  symlinkSync(elsewhere, closesDir(pane))
  assert.throws(() => askClose(pane, 'a'), Error, why)
  assert.deepEqual(readdirSync(elsewhere), [], why)
})
