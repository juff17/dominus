import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { BIN } from '../harness.mjs'
import { check, operationOf, operations } from './openapi.mjs'
import { world } from './world.mjs'

const SECRET = 'hunter2-not-real'
let w
let d
const called = new Set()

async function call(method, path, body) {
  const res = await d.call(method, path, body)
  const o = operationOf(method, path)
  if (o) called.add(`${o.method} ${o.path}`)
  assert.deepEqual(check(method, path, res), [], `${method} ${path} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`)
  return res
}

before(async () => {
  w = await world()
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

const qa = {
  name: 'QA',
  instructions: 'Use the tenant "qa-bots".',
  variables: [
    { name: 'BASE_URL', value: 'https://qa.acme.example', isSecret: false },
    { name: 'PASSWORD', value: SECRET, isSecret: true },
  ],
}

test('environments: added, changed, refused and removed, and a secret is never sent back', async () => {
  assert.deepEqual((await call('GET', '/v1/environments')).body, { environments: [], store: 'file', hasKeyring: false })
  const added = await call('POST', '/v1/environments', qa)
  assert.equal(added.status, 201)
  const twice = await call('POST', '/v1/environments', qa)
  assert.deepEqual([twice.status, twice.body.title], [422, 'You already have an environment called QA.'])
  assert.equal((await call('POST', '/v1/environments', { name: 'X', variables: 'no' })).status, 422)
  const changed = await call('PUT', `/v1/environments/${added.body.id}`, { ...qa, name: 'QA EU', variables: [qa.variables[0], { name: 'PASSWORD', isSecret: true }] })
  assert.deepEqual([changed.status, changed.body.name], [200, 'QA EU'])
  const listed = await call('GET', '/v1/environments')
  assert.deepEqual(listed.body.environments[0].variables, [qa.variables[0], { name: 'PASSWORD', isSecret: true }])
  assert.ok(!JSON.stringify([added.body, changed.body, listed.body]).includes(SECRET))
  assert.equal((await call('PUT', '/v1/environments/000000000000', qa)).status, 404)
  assert.equal((await call('DELETE', `/v1/environments/${added.body.id}`)).status, 204)
  assert.equal((await call('DELETE', `/v1/environments/${added.body.id}`)).status, 404)
})

test('a reviewer started on an environment can use its secret through dominus-env, and its command line holds none', async () => {
  const { id } = (await call('POST', '/v1/environments', qa)).body
  await call('POST', '/v1/tickets/refresh?wait=true')
  assert.equal((await call('PUT', '/v1/tickets/board?wait=true', { boardId: '42' })).status, 200)
  await call('POST', '/v1/tickets/refresh?wait=true')
  assert.equal((await call('POST', '/v1/tickets/ENG-2/agents', { role: 'review', scope: 'review', environmentId: id })).status, 422)
  assert.equal((await call('POST', '/v1/tickets/ENG-2/agents', { role: 'work', environmentId: id })).status, 422)
  assert.equal((await call('POST', '/v1/tickets/ENG-2/agents', { role: 'review', scope: 'all' })).status, 422)
  const started = await call('POST', '/v1/tickets/ENG-2/agents?wait=true', { role: 'review', scope: 'test', environmentId: id })
  assert.equal(started.body.isOk, true, JSON.stringify(started.body))
  const { args } = w.calls('claude-calls').findLast(c => c.args[0] === '--bg')
  assert.ok(!args.join('\n').includes(SECRET))
  assert.match(args[args.indexOf('--append-system-prompt') + 1], /You test on the QA environment, which I picked\. BASE_URL is https:\/\/qa\.acme\.example\./)
  const { env } = JSON.parse(args[args.indexOf('--settings') + 1])
  const dir = env.DOMINUS_TEST_ENV
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  assert.ok(existsSync(join(dir, 'job.json')), 'the folder knows whose it is')
  assert.equal(readFileSync(env.PLAYWRIGHT_MCP_SECRETS_FILE, 'utf8'), `PASSWORD='${SECRET}'\n`)
  const r = spawnSync(join(BIN, 'dominus-env'), ['--', 'bash', '-c', `[ "$PASSWORD" = ${SECRET} ] && echo "in as $PASSWORD"`], { env: { ...process.env, ...env }, encoding: 'utf8' })
  assert.deepEqual([r.stdout, r.status], ['in as <PASSWORD>\n', 0])
})

test('every environments operation in the spec was called', () => {
  assert.deepEqual(operations.map(o => `${o.method} ${o.path}`).filter(k => k.includes('/v1/environments') && !called.has(k)), [])
})
