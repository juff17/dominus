import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Draft, threadsOf } from './draft-model.ts'

const draft = (notes: Draft['notes']): Pick<Draft, 'version' | 'versions' | 'notes'> => ({
  version: 3,
  versions: [
    { n: 1, by: 'agent', at: 10, why: 'assumed the session card' },
    { n: 2, by: 'agent', at: 20, why: 'added links' },
    { n: 3, by: 'agent', at: 30, why: 'split the criteria' },
  ],
  notes,
})

const lines = (d: ReturnType<typeof draft>, at: number): string[] => threadsOf(d, at).flatMap(t => [t, ...t.replies]).map(x => `${x.who}: ${x.text}${x.tail ? ` (${x.tail})` : ''}`)

test('each version shows the notes as they stood when it was saved', () => {
  const d = draft([
    { id: 'n1', at: 15, text: 'add links', answered: { at: 20, version: 2, reply: 'linked' } },
    { id: 'n2', at: 25, text: 'split them', answered: { at: 30, version: 3, reply: '' } },
    { id: 'n3', at: 35, text: 'shorter' },
  ])
  const v1 = ['Agent: assumed the session card (made v1)']
  const v2 = [...v1, 'You: add links', 'Agent: linked (made v2)']
  assert.deepEqual(lines(d, 1), v1)
  assert.deepEqual(lines(d, 2), v2)
  assert.deepEqual(lines(d, 3), [...v2, 'You: split them', 'Agent: split the criteria (made v3)', 'You: shorter (waiting for the agent)'])
})

test('a note still open when a version was saved shows there without its later reply', () => {
  const d = draft([{ id: 'n1', at: 15, text: 'split them', answered: { at: 30, version: 3, reply: 'done' } }])
  assert.deepEqual(lines(d, 1), ['Agent: assumed the session card (made v1)'])
  assert.deepEqual(lines(d, 2), ['Agent: assumed the session card (made v1)', 'You: split them (answered in v3)', 'Agent: added links (made v2)'])
})
