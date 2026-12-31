import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { asker, until } from './ask.mjs'
import { world } from './world.mjs'

let w
let api

before(async () => {
  w = await world()
  api = asker(await w.dominusd())
  await until('the past agent', async () => (await api.get('/v1/history')).body.agents.some(p => p.id === 's-past'))
})
after(() => w?.close())

const search = async q => (await api.get(`/v1/search?q=${encodeURIComponent(q)}`)).body
const found = async q => (await search(q)).chats.map(c => c.id)

test('a past agent is found by what it answered, in any order, with the words around the match', async () => {
  const { chats, isReading } = await search('twice retries')
  assert.equal(isReading, false)
  assert.deepEqual(chats.map(c => [c.id, c.title, c.repo, c.how]), [['s-past', 'login-retry', 'api', 'finished']])
  assert.match(chats[0].said, /it retries twice/)
  assert.ok(chats[0].at > 0)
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
