import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import { asker, until } from './ask.mjs'
import { world } from './world.mjs'

let w
let api

function damagedIndex(file) {
  const db = new DatabaseSync(file)
  db.exec("PRAGMA user_version = 1; CREATE TABLE chats (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, path TEXT NOT NULL, inode TEXT NOT NULL, read INTEGER NOT NULL); CREATE VIRTUAL TABLE said USING fts5(text, tokenize = 'porter unicode61');")
  db.close()
  const bytes = readFileSync(file)
  writeFileSync(file, bytes.fill(0x5a, 4096))
}

before(async () => {
  w = await world()
  damagedIndex(join(w.env.XDG_STATE_HOME, 'agent-hub', 'chats.db'))
  api = asker(await w.dominusd())
  await until('the past agent', async () => (await api.get('/v1/history')).body.agents.some(p => p.id === 's-past'))
})
after(() => w?.close())

const search = async q => (await api.get(`/v1/search?q=${encodeURIComponent(q)}`)).body
const found = async q => (await search(q)).chats.map(c => c.id)

test('a past agent is found by what it answered, in any order, with the words around the match', async () => {
  let chats
  await until('every chat to be read', async () => {
    const now = await search('twice retries')
    chats = now.chats
    return !now.isReading
  })
  assert.deepEqual(chats.map(c => [c.id, c.title, c.repo, c.how]), [['s-past', 'login-retry', 'api', 'finished']])
  assert.match(chats[0].said, /it retries twice/)
  assert.ok(chats[0].at > 0)
})

test('the damaged index this world began with was rebuilt for that search, and the log says so', () => {
  assert.match(readFileSync(join(w.env.XDG_STATE_HOME, 'agent-hub', 'logs', 'dominusd.log'), 'utf8'), /chat index damaged/)
})

test('an agent on the board is found too, and has not ended', async () => {
  const live = (await api.get('/v1/agents')).body.agents.find(a => a.id === 's-done')
  const { chats } = await search(live.last.text.split(/\s+/).slice(0, 3).join(' '))
  assert.equal(chats.find(c => c.id === 's-done')?.how, null)
})

test('nothing typed finds nothing', async () => {
  assert.deepEqual([await found(''), await found('  '), await found('nobody said this')], [[], [], []])
})

test('a search of more than 200 characters is refused', async () => {
  assert.equal((await api.get(`/v1/search?q=${'x'.repeat(200)}`)).status, 200)
  assert.equal((await api.get(`/v1/search?q=${'x'.repeat(201)}`)).status, 422)
})

test('a past agent removed from History is no longer found', async () => {
  assert.equal((await api.call('DELETE', '/v1/history/s-past')).status, 204)
  assert.deepEqual(await found('retries twice'), [])
})
