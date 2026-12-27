import assert from 'node:assert/strict'

import { fc, holds } from '../../../tests/property.ts'
import { type Diff, Mark, diffMarkdown } from './markdowndiff.ts'

const piece = fc.constantFrom('# Head', 'Some words.', 'Other words.', '- one', '- two', '- three', '1. first', '| a | b |\n| --- | --- |\n| 1 | 2 |', '| c | d |', '```\ncode\n```', '> quote', '')
const markdown = fc.array(piece, { maxLength: 8 }).map(pieces => pieces.join('\n'))

function without(diff: Diff, dropped: Mark): string[] {
  const parts = diff.blocks.flatMap((b): { mark?: Mark }[] => (b.t === 'list' ? b.items : b.t === 'table' ? b.rows : [b]))
  return parts.filter(p => p.mark !== dropped).map(({ mark: _mark, ...rest }) => JSON.stringify(rest))
}

holds('a text against itself shows no change', fc.property(markdown, text => {
  const { added, removed } = diffMarkdown(text, text)
  assert.deepEqual({ added, removed }, { added: 0, removed: 0 })
}))

holds('leaving out what was removed gives the new text, and leaving out what was added gives the old one', fc.property(markdown, markdown, (was, now) => {
  const diff = diffMarkdown(was, now)
  assert.deepEqual(without(diff, Mark.Del), without(diffMarkdown(now, now), Mark.Del))
  assert.deepEqual(without(diff, Mark.Add), without(diffMarkdown(was, was), Mark.Add))
}))
