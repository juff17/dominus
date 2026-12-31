import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { asAgentOf, asker } from './ask.mjs'
import { nameOf, operations } from './openapi.mjs'
import { AGENTS_MAY, LOG_AGENTS_ONLY, OLD_SCOPES, SCOPES } from './scopes.mjs'
import { world } from './world.mjs'

const NEEDED = { ...SCOPES, ...OLD_SCOPES }
const HOLDS = {
  yours: ['read', 'act', 'propose', 'spawn', 'approve', 'admin', 'local'],
  reader: ['read'],
  actor: ['read', 'act'],
}

let w
let call
let open
let tokens

before(async () => {
  w = await world({ pushesTo: 'github.com/jd/gizmo' })
  const d = await w.dominusd()
  ;({ call } = asker(d))
  open = d.events
  const mint = async (name, scopes) => ({ authorization: `Bearer ${(await call('POST', '/v1/tokens', { name, scopes })).body.token}` })
  tokens = { yours: {}, reader: await mint('reader', ['read']), actor: await mint('actor', ['read', 'act']), agent: asAgentOf(w), stranger: { authorization: 'Bearer not-a-token' }, none: { authorization: '' } }
})
after(async () => {
  await w?.close()
})

function mayCall(who, name) {
  const scope = NEEDED[name]
  if (scope === 'public') return true
  return who === 'agent' ? AGENTS_MAY.includes(name) && !LOG_AGENTS_ONLY.includes(name) : (HOLDS[who] ?? []).includes(scope)
}

async function gotIn(who, o) {
  if (nameOf(o) === 'GET /v1/events' && mayCall(who, nameOf(o))) return true
  const path = o.path.replace(/\{\w+\}/g, 'nobody')
  const asked = { ...tokens[who], ...(o.method === 'GET' ? {} : { 'idempotency-key': 'two words' }) }
  const res = await call(o.method, path, o.op.requestBody ? {} : undefined, asked)
  if (o.method !== 'GET') assert.ok([400, 401, 403].includes(res.status), `${nameOf(o)} ran for ${who}: ${res.status}`)
  return res.status !== 401 && !(res.status === 403 && res.body.type === 'forbidden')
}

test('every endpoint lets in only the tokens the table names, whoever asks', async () => {
  assert.deepEqual(operations.map(nameOf).sort(), Object.keys(NEEDED).sort())
  const results = []
  for (const who of Object.keys(tokens)) {
    // ast-grep-ignore: await-in-loop
    results.push(...(await Promise.all(operations.map(async o => ({ who, name: nameOf(o), isIn: await gotIn(who, o) })))))
  }
  const wrong = results.filter(r => r.isIn !== mayCall(r.who, r.name)).map(r => `${r.name}: ${r.who} ${r.isIn ? 'got in' : 'was refused'}`)
  assert.deepEqual(wrong, [], 'A permission changed. If that is meant, change tests/e2e/scopes.mjs by hand and say so in the PR')
})

test('your own token follows the stream, with changes or without', async () => {
  const stream = open()
  try {
    assert.ok(await stream.until(e => e.event === 'snapshot'))
  } finally {
    stream.stop()
  }
})
