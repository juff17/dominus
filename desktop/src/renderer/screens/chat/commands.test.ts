import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findCommands, hintFor, piecesOf, slashIn } from './commands.ts'

const c = (name: string, what = '', aliases: string[] = [], args = '') => ({ name, what, args, from: '', aliases })
const ALL = [c('dominus:check', 'Review and test one change', [], '[ticket]'), c('dominus:review', 'Review a change'), c('review', 'Review a pull request'), c('code-review', 'Review the diff'), c('usage', 'Show the cost', ['cost', 'stats']), c('compact', 'Shorten the talk'), c('preview', '')]
const names = (q: string) => findCommands(ALL, q).map(x => x.name)

test('the list opens on a / at the start, until a space', () => {
  assert.deepEqual(['/', '/Rev', '/review x', 'a /rev', ''].map(slashIn), ['', 'rev', null, null, null])
})

test('a lone / lists everything in its own order', () => {
  assert.deepEqual(names(''), ALL.map(x => x.name))
})

test('the start of a name or of a plugin’s skill comes first, then of a word, then anywhere, then in the words about it', () => {
  assert.deepEqual(names('rev'), ['review', 'dominus:review', 'code-review', 'preview', 'dominus:check'])
})

test('letters with gaps match, and an alias finds its command', () => {
  assert.deepEqual(names('dmchk'), ['dominus:check'])
  assert.equal(names('cost')[0], 'usage')
  assert.deepEqual(names('zzz'), [])
})

test('the matched letters are marked', () => {
  const [found] = findCommands(ALL, 'check')
  assert.deepEqual(piecesOf(found.name, found.at), [{ text: 'dominus:', isHit: false }, { text: 'check', isHit: true }])
})

test('the hint shows once the skill is picked, until you write', () => {
  assert.deepEqual(['/dominus:check ', '/dominus:check', '/dominus:check a', '/review '].map(x => hintFor(ALL, x)), ['[ticket]', '', '', ''])
})
