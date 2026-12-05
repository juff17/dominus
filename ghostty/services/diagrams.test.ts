import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pictureId, withoutDiagram } from './diagrams.ts'

const d = (name: string) => ({ title: name, file: `/c/panes/${name}.png`, width: 1, height: 1 })

test('a closed diagram leaves the list, the one showing stays current, and the rest of the file is kept', () => {
  const state = { session: 's1', diagrams: [d('a'), d('b'), d('c')], current: 2 }
  assert.equal(pictureId(d('b')), 'b')
  assert.deepEqual(withoutDiagram(state, 'a'), { session: 's1', diagrams: [d('b'), d('c')], current: 1 })
  assert.deepEqual(withoutDiagram(state, 'c'), { session: 's1', diagrams: [d('a'), d('b')], current: 1 })
  assert.deepEqual(withoutDiagram({ diagrams: [d('a')], current: 0 }, 'a'), { diagrams: [], current: 0 })
  assert.equal(withoutDiagram(state, 'nope'), undefined)
})
