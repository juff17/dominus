import assert from 'node:assert/strict'

import { fc, holds } from '../../../tests/property.ts'
import { blocks } from './markdown.ts'
import { type Diff, Mark, diffMarkdown } from './markdowndiff.ts'

const piece = fc.constantFrom('# Head', 'Some words.', 'Other words.', '- one', '- two', '- three', '1. first', '| a | b |\n| --- | --- |\n| 1 | 2 |', '| c | d |', '```\ncode\n```', '> quote', '---', '2. second', '')
const markdown = fc.array(piece, { maxLength: 8 }).map(pieces => pieces.join('\n'))

type Marked = { mark?: Mark }
const partsOf = (diff: Diff): Marked[] => diff.blocks.flatMap((b): Marked[] => (b.t === 'list' ? b.items : b.t === 'table' ? b.rows : [b]))

function plain(text: string): object[] {
  return blocks(text).flatMap((b): object[] => {
    if (b.t === 'list') return b.items
    if (b.t === 'table') return [...(b.head ? [{ cells: b.head, isHead: true }] : []), ...b.rows.map(cells => ({ cells, isHead: false }))]
    return [b]
  })
}

const without = (diff: Diff, dropped: Mark): object[] => partsOf(diff).flatMap(({ mark, ...rest }) => (mark === dropped ? [] : [rest]))

holds('a text against itself shows no change', fc.property(markdown, text => {
  const { added, removed } = diffMarkdown(text, text)
  assert.deepEqual({ added, removed }, { added: 0, removed: 0 })
}))

holds('leaving out what was removed gives the new text, leaving out what was added gives the old one, and both are counted', fc.property(markdown, markdown, (was, now) => {
  const diff = diffMarkdown(was, now)
  assert.deepEqual(without(diff, Mark.Del), plain(now))
  assert.deepEqual(without(diff, Mark.Add), plain(was))
  const count = (mark: Mark) => partsOf(diff).filter(p => p.mark === mark).length
  assert.deepEqual([diff.added, diff.removed], [count(Mark.Add), count(Mark.Del)])
}))
