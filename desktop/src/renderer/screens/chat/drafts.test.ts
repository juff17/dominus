import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MOST_ABSENT, draftStore } from './drafts.ts'

const shot = (n: number) => ({ n, path: `/tmp/${n}.png`, url: `blob:${n}` })
function store() {
  const gone: string[] = []
  const drafts = draftStore(images => void gone.push(...images.map(i => i.url)))
  return {
    gone,
    drafts,
    write: (id: string, text: string, ...images: ReturnType<typeof shot>[]) => drafts.change(id, was => ({ text: was.text + text, images: [...was.images, ...images] })),
    at: (id: string) => [drafts.of(id).text, drafts.of(id).images.map(i => i.n)],
  }
}

test('what you typed and attached right after a /clear is there under the agent’s new id', () => {
  const { drafts, write, at, gone } = store()
  drafts.follow([{ id: 'a' }, { id: 'x' }])
  write('a', 'Now fix the lo', shot(1))
  write('x', 'Else')
  assert.equal(drafts.follow([{ id: 'x' }, { id: 'b', formerIds: ['a'] }]), true)
  write('b', 'gin page')
  assert.deepEqual([at('b'), at('x'), gone], [['Now fix the login page', [1]], ['Else', []], []])
  assert.equal(drafts.follow([{ id: 'x' }, { id: 'b', formerIds: ['a'] }]), false)
})

test('a message refused after the agent moved on goes back to the box it has now', () => {
  const { drafts, write, at } = store()
  drafts.follow([{ id: 'b', formerIds: ['a'] }])
  write('b', 'Newer')
  drafts.change('a', was => ({ text: `Refused\n${was.text}`, images: [shot(1), ...was.images] }))
  assert.deepEqual(at('b'), ['Refused\nNewer', [1]])
})

test('an agent that has the old id now keeps its own draft', () => {
  const { drafts, write, at } = store()
  drafts.follow([{ id: 'b', formerIds: ['a'] }, { id: 'a' }])
  write('a', 'For the reopened one')
  drafts.follow([{ id: 'b', formerIds: ['a'] }, { id: 'a' }])
  assert.deepEqual([at('a'), at('b')], [['For the reopened one', []], ['', []]])
})

test('an agent that is out of the list for a while finds its text and its images together', () => {
  const { drafts, write, at, gone } = store()
  drafts.follow([{ id: 'a' }])
  write('a', 'Make it look like this', shot(1))
  drafts.follow([])
  drafts.follow([{ id: 'a' }])
  assert.deepEqual([at('a'), gone], [['Make it look like this', [1]], []])
})

test('images of agents long gone are let go with their text, oldest first, and plain text stays', () => {
  const { drafts, write, at, gone } = store()
  write('words', 'Only words')
  for (let n = 1; n <= MOST_ABSENT + 1; n++) write(`gone-${n}`, 'Like this', shot(n))
  write('here', 'Like this', shot(99))
  assert.equal(drafts.follow([{ id: 'here' }]), true)
  assert.deepEqual([at('gone-1'), at('gone-2'), at('here'), at('words'), gone], [['', []], ['Like this', [2]], ['Like this', [99]], ['Only words', []], ['blob:1']])
})

test('an emptied draft holds nothing, so nothing is let go twice', () => {
  const { drafts, write, at, gone } = store()
  write('a', 'Look', shot(1))
  drafts.change('a', () => ({ text: '', images: [] }))
  assert.equal(drafts.follow([]), false)
  assert.deepEqual([at('a'), gone], [['', []], []])
})
