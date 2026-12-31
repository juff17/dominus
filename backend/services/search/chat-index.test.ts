import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'

import type { Logger } from '../../core/log.ts'
import { type Chat, chatIndex, isDamaged, removeIndex } from './chat-index.ts'

const root = mkdtempSync(join(tmpdir(), 'chat-index-test-'))
after(() => rmSync(root, { recursive: true, force: true }))

const none = () => {}

function setUp(name: string) {
  const warned: string[] = []
  const lines: string[] = []
  const file = join(root, `${name}.db`)
  const open = () =>
    chatIndex({
      file,
      log: { debug: none, info: none, warn: (m: string) => void warned.push(m), error: none, enabled: () => false } as unknown as Logger,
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

test('a chat is found by words in any order, and by any start of a word, however long', async () => {
  const { open, chat } = setUp('words')
  const index = open()
  await index.sync([chat('a', 'Fix the session browser configuration\n'), chat('b', 'Retry the refunds\n')])
  for (const q of ['browser session', 'BROWS', 'configurat', 'configuration', 'the "session', 'session\0browser']) assert.deepEqual(ids(index.search(q, 20)), ['a'], q)
  for (const q of ['session refunds', 'rowser', '', ' - ', '\0', '"', 'x']) assert.deepEqual(index.search(q, 20), [], q)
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

test('the index is kept across restarts, and only the user can read it', async () => {
  const { file, open, chat, lines } = setUp('kept')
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
})

test('a file that is no database is told apart as damaged, and once removed a new index starts', async () => {
  const { file, open, chat } = setUp('damaged')
  writeFileSync(file, 'not a database, only some text that is long enough to be read as a header, and then some more of it')
  assert.throws(open, isDamaged)
  removeIndex(file)
  const index = open()
  await index.sync([chat('a', 'refunds\n')])
  assert.deepEqual(ids(index.search('refunds', 20)), ['a'])
  index.close()
  assert.equal(isDamaged(new Error('refused')), false)
})

test('an index of another version starts over', async () => {
  const { file, open, chat } = setUp('version')
  const a = chat('a', 'refunds\n')
  const first = open()
  await first.sync([a])
  first.close()
  const db = new DatabaseSync(file)
  db.exec('PRAGMA user_version = 99')
  db.close()
  const second = open()
  assert.deepEqual(second.search('refunds', 20), [])
  await second.sync([a])
  assert.deepEqual(ids(second.search('refunds', 20)), ['a'])
  second.close()
})

test('a database that can’t be written fails the sync, not as if nothing matched', async () => {
  const { file, open, chat, warned } = setUp('locked')
  const index = open()
  const other = new DatabaseSync(file)
  other.exec('BEGIN IMMEDIATE')
  await assert.rejects(index.sync([chat('a', 'refunds\n'), chat('b', 'refunds\n')]), /database is locked/)
  assert.deepEqual(warned, [])
  other.exec('ROLLBACK')
  other.close()
  await index.sync([chat('a', 'refunds\n')])
  assert.deepEqual(ids(index.search('refunds', 20)), ['a'])
  index.close()
})

test('the line shown is where the most words stand together, and marks what is cut', async () => {
  const { open, chat } = setUp('passage')
  const index = open()
  await index.sync([chat('a', `refunds alone ${'x '.repeat(200)}then the refunds failed twice ${'y '.repeat(200)}\n`)])
  const said = index.search('twice refunds', 20)[0]?.said ?? ''
  assert.match(said, /^…x .*then the refunds failed twice y.*…$/)
  assert.ok(said.length < 200, said)
  index.close()
})
