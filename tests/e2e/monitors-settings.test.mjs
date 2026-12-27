import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { LOGIN } from '../fixtures/names.ts'
import { asker, until } from './ask.mjs'
import { check } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d
let api

before(async () => {
  w = await world()
  d = await w.dominusd()
  api = asker(d)
})
after(async () => {
  await w?.close()
})

test('automations: the starting rules, one changed, and a settings reset that leaves them alone', async () => {
  const list = await d.call('GET', '/v1/automations')
  assert.deepEqual(check('GET', '/v1/automations', list), [])
  const flaky = list.body.rules.filter(r => r.app === 'github' && r.event === 'flaky')
  assert.deepEqual(flaky.map(r => [r.which, r.gate]), [['pr', 'ask'], ['pipeline', 'auto']])
  const changed = await d.call('PUT', '/v1/automations/github/flaky', { rules: flaky.map(r => ({ ...r, gate: 'ask' })) })
  assert.deepEqual(check('PUT', '/v1/automations/{app}/{event}', changed), [])
  const reset = await d.call('DELETE', '/v1/settings')
  assert.equal(reset.status, 200)
  const after = (await d.call('GET', '/v1/automations')).body.rules.filter(r => r.app === 'github' && r.event === 'flaky')
  assert.deepEqual(after.map(r => r.gate), ['ask', 'ask'])
})

test('logins: each GitHub host checked with gh, and checked again on asking', async () => {
  const logins = await until('the first check', async () => {
    const l = (await api.get('/v1/logins')).body.logins
    return l.length && l.every(x => x.state !== 'checking') ? l : null
  })
  const gh = logins.find(x => x.cli === 'gh' && x.host === 'github.com')
  assert.ok(gh, JSON.stringify(logins))
  assert.deepEqual([gh.state, gh.account, gh.source, gh.missingScopes], ['in', LOGIN, 'keyring', []])
  assert.deepEqual(gh.argv, ['gh', 'auth', 'login', '--hostname', 'github.com'])
  const asked = () => w.calls('forge-calls').filter(c => c[0] === 'gh' && c[1] === 'auth').length
  const before = asked()
  const again = await api.post('/v1/logins/check?cli=gh&host=github.com&wait=true')
  assert.equal(asked(), before + 1, 'gh wasn’t asked again')
  assert.equal(again.status, 200)
  assert.equal(again.body.isOk, true, again.body.message)
  assert.match(again.body.message, /logged in to github\.com as jd/)
  assert.equal((await api.post('/v1/logins/check?cli=gh')).status, 422)
  assert.equal((await api.post('/v1/logins/check?cli=svn&host=x')).status, 422)
})
