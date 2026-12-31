import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { asker } from './ask.mjs'
import { world } from './world.mjs'

const TOKEN = 'token-not-real'
let w
let api
let ring

const envText = () => readFileSync(w.env.DOMINUS_ENV_FILE, 'utf8')
const inFile = token => writeFileSync(w.env.DOMINUS_ENV_FILE, `JIRA_SITE=${ring.site}\nJIRA_EMAIL=me@example.com\nJIRA_TOKEN_KIND=classic\n${token ? `JIRA_API_TOKEN=${token}\n` : ''}`)

before(async () => {
  w = await world()
  ring = { site: w.env.JIRA_SITE, file: join(w.root, 'keyring'), locked: join(w.root, 'keyring-locked') }
  for (const k of ['JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'JIRA_TOKEN_KIND', 'DOMINUS_KEYRING']) delete w.env[k]
  writeFileSync(join(w.bin, 'secret-tool'), `#!/bin/sh\n[ -e "${ring.locked}" ] && exit 1\ncase $1 in\n  store) cat >"${ring.file}" ;;\n  lookup) cat "${ring.file}" ;;\n  clear) : >"${ring.file}" ;;\nesac\n`, { mode: 0o755 })
  inFile('')
  api = asker(await w.dominusd())
})
after(async () => {
  await w?.close()
})

test('moving the token to the keyring: nothing to move, a keyring that refuses it, then moved out of the file', async () => {
  assert.equal((await api.put('/v1/jira', { store: 'keyring', email: 'me@example.com' })).status, 422)
  const none = await api.put('/v1/jira', { store: 'keyring' })
  assert.deepEqual([none.status, none.body.type], [409, 'no-token'])
  const fields = await api.get('/v1/tickets/fields?fresh=true')
  assert.deepEqual([fields.status, fields.body.type], [422, 'not-set-up'])

  inFile(TOKEN)
  writeFileSync(ring.locked, '')
  const refused = await api.put('/v1/jira', { store: 'keyring' })
  assert.deepEqual([refused.status, refused.body.type], [409, 'keyring-refused'])
  assert.match(envText(), new RegExp(`^JIRA_API_TOKEN=${TOKEN}$`, 'm'), 'the only copy of the token was lost')

  w.box.write(ring.locked, '')
  writeFileSync(join(w.bin, 'secret-tool'), readFileSync(join(w.bin, 'secret-tool'), 'utf8').replace(/^\[ -e .*\n/m, ''))
  const moved = await api.put('/v1/jira', { store: 'keyring' })
  assert.equal(moved.status, 200, JSON.stringify(moved.body))
  assert.deepEqual([moved.body.isTokenSet, moved.body.store], [true, 'keyring'])
  assert.equal(readFileSync(ring.file, 'utf8'), TOKEN)
  assert.doesNotMatch(envText() + JSON.stringify(moved.body), new RegExp(TOKEN))
  inFile(TOKEN)
  const old = await api.post('/v1/jira/keyring')
  assert.deepEqual([old.status, old.body.store, 'name' in old.body], [200, 'keyring', false], 'the old address still moves it')
})

test('a login Jira turns down is refused, and the one saved before stays', async () => {
  const had = [envText(), readFileSync(ring.file, 'utf8')]
  w.jiraSaid.set('/rest/api/3/myself', { status: 401, body: {} })
  const r = await api.put('/v1/jira', { token: 'wrong-not-real' })
  assert.deepEqual([r.status, r.body.type], [409, 'jira-refused'])
  assert.deepEqual([envText(), readFileSync(ring.file, 'utf8')], had)
  assert.doesNotMatch(JSON.stringify(r.body), /wrong-not-real/)
})
