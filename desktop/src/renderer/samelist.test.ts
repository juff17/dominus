import assert from 'node:assert/strict'
import { test } from 'node:test'
import { h, render } from 'preact'
import { useSameList } from './samelist.ts'

type File = { path: string; rev: string; flags?: string[] }

function lists() {
  const root = { nodeType: 1, childNodes: [], firstChild: null, namespaceURI: 'http://www.w3.org/1999/xhtml' } as object as Element
  let got: readonly File[] = []
  const Part = ({ files }: { files: readonly File[] }) => {
    got = useSameList(files, f => f.path)
    return null
  }
  return (files: readonly File[]) => {
    render(h(Part, { files }), root)
    return got
  }
}

const read = (): File[] => [{ path: 'a', rev: '1', flags: ['x'] }, { path: 'b', rev: '1' }, { path: 'c', rev: '1' }]

test('a list read again with nothing new is the same list', () => {
  const next = lists()
  const first = next(read())
  assert.equal(next(read()), first)
  assert.equal(next(read()), first)
})

test('only a changed item is a new one, however deep the change, and it is the one just read', () => {
  const next = lists()
  const [a, b, c] = next(read())
  const now = read()
  now[0].flags = ['y']
  now[1].rev = '2'
  const list = next(now)
  assert.deepEqual(list, now)
  assert.deepEqual([list[0] === a, list[1] === b, list[2] === c], [false, false, true])
  assert.equal(next(structuredClone(now)), list)
})

test('added, dropped and moved items show in the new order, and the rest stay the same ones', () => {
  const next = lists()
  const [a, b, c] = next(read())
  const more = next([...read(), { path: 'd', rev: '1' }])
  assert.deepEqual(more.map(f => f.path), ['a', 'b', 'c', 'd'])
  const moved = next([read()[2], read()[0]])
  assert.deepEqual([moved.length, moved[0] === c, moved[1] === a], [2, true, true])
  const back = next(read())
  assert.deepEqual(back, read())
  assert.notEqual(back[1], b)
})
