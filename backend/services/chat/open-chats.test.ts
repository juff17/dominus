import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { watchPath } from '../../core/watching.ts'
import { openChats } from './open-chats.ts'

function world(t: TestContext, o: Parameters<typeof openChats>[1] = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'open-chats-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const told: string[] = []
  let heard = () => {}
  const chats = openChats(id => {
    told.push(id)
    heard()
  }, { forMs: 60_000, ...o })
  const next = () => new Promise<void>(done => (heard = done))
  const file = (id: string) => join(dir, `${id}.jsonl`)
  const write = (id: string) => appendFileSync(file(id), 'line\n')
  return { chats, told, next, file, write, dir }
}

test('a write to an open chat is told, one to a chat nobody asked for never is', async t => {
  const { chats, told, next, file, write } = world(t)
  write('open')
  write('other')
  assert.equal(chats.asked('open', [file('open')]), true)
  assert.deepEqual(told, [], 'the one who asks gets the chat, so asking tells nothing')
  const first = next()
  write('other')
  write('open')
  await first
  assert.deepEqual(told, ['open'])
})

test('a burst of writes is told a few times, not once each, and the last one always is', async t => {
  const { chats, told, next, file, write } = world(t)
  write('a')
  chats.asked('a', [file('a')])
  const first = next()
  for (let i = 0; i < 500; i++) write('a')
  await first
  const last = next()
  write('a')
  await last
  assert.ok(told.length <= 3, `told ${told.length} times`)
})

test('a chat that isn’t asked for any more is no longer watched, and is again once asked for', async t => {
  const ended: string[] = []
  const { chats, told, next, file, write } = world(t, {
    forMs: 30,
    watch: (path, onChange) => {
      const w = watchPath(path, onChange)
      return { ...w, stop: () => (ended.push(path), w.stop(), isOver()) }
    },
  })
  let isOver = () => {}
  const over = new Promise<void>(done => (isOver = done))
  write('a')
  chats.asked('a', [file('a')])
  await over
  assert.deepEqual(ended, [file('a')])
  told.length = 0
  const again = next()
  chats.asked('a', [file('a')])
  write('a')
  await again
  assert.deepEqual(told, ['a'])
})

test('a transcript that isn’t there yet is not watched, and one that is replaced still is', async t => {
  const { chats, next, file, write } = world(t)
  assert.equal(chats.asked('a', []), false)
  assert.equal(chats.asked('a', [file('a')]), false)
  write('a')
  assert.equal(chats.asked('a', [file('a')]), true)
  writeFileSync(`${file('a')}.new`, 'other\n')
  const replaced = next()
  renameSync(`${file('a')}.new`, file('a'))
  await replaced
  assert.equal(chats.asked('a', [file('a')]), true)
  const more = next()
  write('a')
  await more
})

test('where the disk tells of no writes, the app is told to ask by itself, and no longer once it does', t => {
  let tell = () => {}
  const { chats, file, write } = world(t, { watch: (_, onChange) => ((tell = onChange), { look: () => {}, isOn: () => true, stop: () => {} }) })
  write('a')
  const ask = () => chats.asked('a', [file('a')])
  assert.equal(ask(), true)
  write('a')
  assert.equal(ask(), true, 'its news may still be on its way')
  write('a')
  assert.equal(ask(), false)
  assert.equal(ask(), false)
  write('a')
  tell()
  assert.equal(ask(), true)
})

test('a watch that throws leaves the app to ask by itself, and is tried again', t => {
  let isBroken = true
  const { chats, file, write } = world(t, {
    watch: (path, onChange) => {
      if (isBroken) throw new Error('no watches left')
      return watchPath(path, onChange)
    },
  })
  write('a')
  assert.equal(chats.asked('a', [file('a')]), false)
  isBroken = false
  assert.equal(chats.asked('a', [file('a')]), true)
})

test('a write beside the transcript, in the folder of its subagents, is told once that folder is there', async t => {
  const { chats, told, next, file, write, dir } = world(t)
  const helpers = join(dir, 'a', 'subagents')
  write('a')
  assert.equal(chats.asked('a', [file('a')]), true)
  assert.equal(chats.covers('a', [file('a'), helpers]), false, 'one it was not asked for')
  assert.equal(chats.asked('a', [file('a'), helpers]), false, 'one that isn’t there yet')
  mkdirSync(helpers, { recursive: true })
  assert.equal(chats.asked('a', [file('a'), helpers]), true)
  const heard = next()
  appendFileSync(join(helpers, 'agent-1.jsonl'), 'line\n')
  await heard
  assert.deepEqual(told, ['a'])
})
