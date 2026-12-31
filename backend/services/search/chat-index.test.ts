import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { type Chat, chatIndex } from './chat-index.ts'

const root = mkdtempSync(join(tmpdir(), 'chat-index-test-'))
after(() => rmSync(root, { recursive: true, force: true }))

function setUp(name: string) {
  const warned: string[] = []
  const lines: string[] = []
  const file = join(root, `${name}.db`)
  const open = () =>
    chatIndex({
      file,
      log: { info: () => {}, warn: m => void warned.push(m) },
      saidOn: line => {
        lines.push(line)
        if (line === 'broken') throw new Error('broken')
        return [line]
      },
    })
  const chat = (id: string, text: string): Chat => {
    const path = join(root, `${name}-${id}.jsonl`)
    writeFileSync(path, text)
    return { id, path }
  }
  return { file, open, chat, warned, lines }
}
const ids = (found: { id: string }[]) => found.map(f => f.id).sort()

test('a chat is found by words in any order, by the start of a word, and by another form of it', async () => {
  const { open, chat } = setUp('words')
  const index = open()
  await index.sync([chat('a', 'Fix the session browser\n'), chat('b', 'Retry the refunds\n')])
  for (const q of ['browser session', 'BROWS', 'fixes', 'the "session']) assert.deepEqual(ids(index.search(q, 20)), ['a'], q)
  for (const q of ['session refunds', '', ' - ', '"', 'x']) assert.deepEqual(index.search(q, 20), [], q)
  index.close()
})

test('the exact phrase comes before the same words apart, and the match is shown on one line', async () => {
  const { open, chat } = setUp('rank')
  const index = open()
  await index.sync([chat('apart', 'browser one session two\n'), chat('phrase', 'open the session browser\nnow please\n')])
  const found = index.search('session browser', 20)
  assert.deepEqual(found.map(f => f.id), ['phrase', 'apart'])
  assert.equal(found[0]?.said, 'open the session browser now please')
  assert.equal(index.search('session', 1).length, 1)
  index.close()
})

test('a chat that grew is read only from where it stopped, and an unfinished line waits for its end', async () => {
  const { open, chat, lines } = setUp('grow')
  const index = open()
  const a = chat('a', 'first words\nhalf of')
  await index.sync([a])
  assert.deepEqual(index.search('half', 20), [])
  lines.length = 0
  appendFileSync(a.path, ' a line\n')
  await index.sync([a])
  assert.deepEqual(lines, ['half of a line'])
  assert.deepEqual([ids(index.search('first line', 20)), ids(index.search('half', 20))], [['a'], ['a']])
  lines.length = 0
  await index.sync([a])
  assert.deepEqual(lines, [])
  index.close()
})

test('a chat written anew loses its old words, and one that is gone from the list is no longer found', async () => {
  const { open, chat } = setUp('anew')
  const index = open()
  const a = chat('a', 'the old words were here\n')
  const b = chat('b', 'refunds\n')
  await index.sync([a, b])
  writeFileSync(a.path, 'new\n')
  await index.sync([a])
  assert.deepEqual([index.search('old', 20), ids(index.search('new', 20)), index.search('refunds', 20)], [[], ['a'], []])
  index.close()
})

test('one unreadable chat is logged and leaves the rest searchable', async () => {
  const { open, chat, warned } = setUp('unreadable')
  const index = open()
  await index.sync([chat('a', 'broken\n'), chat('b', 'refunds\n')])
  assert.deepEqual([warned, ids(index.search('refunds', 20))], [['chat not indexed'], ['b']])
  index.close()
})

test('the index is kept across restarts, only the user can read it, and a damaged one is rebuilt', async () => {
  const { file, open, chat, warned, lines } = setUp('kept')
  const a = chat('a', 'refunds\n')
  const first = open()
  await first.sync([a])
  first.close()
  assert.equal(statSync(file).mode & 0o777, 0o600)
  lines.length = 0
  const second = open()
  await second.sync([a])
  assert.deepEqual([lines, ids(second.search('refunds', 20))], [[], ['a']])
  second.close()
  writeFileSync(file, 'not a database, only some text that is long enough to be read as a header')
  const third = open()
  await third.sync([a])
  assert.deepEqual([warned, ids(third.search('refunds', 20))], [['chat index rebuilt'], ['a']])
  third.close()
})
