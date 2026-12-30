import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { BIN } from '../harness.mjs'
import { check } from './openapi.mjs'
import { world } from './world.mjs'
import { QA_SECRET, QA_VALUES } from '../fixtures/names.ts'

let w
let d

async function call(method, path, body) {
  const res = await d.call(method, path, body)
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
  variables: QA_VALUES,
}

test('environments: added, changed, refused and removed, and a secret is never sent back', async () => {
  assert.deepEqual((await call('GET', '/v1/environments')).body, { environments: [], store: 'file', hasKeyring: false })
  const added = await call('POST', '/v1/environments', qa)
  assert.equal(added.status, 201)
  const twice = await call('POST', '/v1/environments', qa)
  assert.deepEqual([twice.status, twice.body.title], [422, 'You already have an environment called QA.'])
  assert.equal((await call('POST', '/v1/environments', { name: 'X', variables: 'no' })).status, 422)
  const changed = await call('PUT', `/v1/environments/${added.body.id}`, { ...qa, name: 'QA 2', variables: [qa.variables[0], { name: 'PASSWORD', isSecret: true }] })
  assert.deepEqual([changed.status, changed.body.name], [200, 'QA 2'])
  const listed = await call('GET', '/v1/environments')
  assert.deepEqual(listed.body.environments[0].variables, [qa.variables[0], { name: 'PASSWORD', isSecret: true }])
  assert.ok(!JSON.stringify([added.body, changed.body, listed.body]).includes(QA_SECRET))
  assert.equal((await call('PUT', '/v1/environments/000000000000', qa)).status, 404)
  assert.equal((await call('PUT', `/v1/environments/${added.body.id}`, { ...qa, name: ' ' })).status, 422)
  assert.deepEqual((await call('GET', '/v1/environments')).body, listed.body, 'a refused change was saved')
  const secrets = () => readFileSync(join(w.env.XDG_CONFIG_HOME, 'dominus', 'environment-secrets.json'), 'utf8')
  assert.ok(secrets().includes(QA_SECRET), 'a change that left the secret out dropped the saved one')
  assert.equal((await call('DELETE', `/v1/environments/${added.body.id}`)).status, 204)
  assert.ok(!secrets().includes(QA_SECRET), 'the secret outlived its environment')
  assert.equal((await call('DELETE', `/v1/environments/${added.body.id}`)).status, 404)
})

test('a reviewer started on an environment can use its secret through dominus-env, and its command line holds none', async () => {
  const { id } = (await call('POST', '/v1/environments', qa)).body
  await call('POST', '/v1/tickets/refresh?wait=true')
  assert.equal((await call('PUT', '/v1/tickets/board?wait=true', { boardId: '42' })).status, 200)
  await call('POST', '/v1/tickets/refresh?wait=true')
  assert.equal((await call('POST', '/v1/tickets/ENG-2/agents', { role: 'review', scope: 'review', environmentId: id })).status, 422)
  assert.equal((await call('POST', '/v1/tickets/ENG-2/agents', { role: 'review', scope: 'all' })).status, 422)
  const started = await call('POST', '/v1/tickets/ENG-2/agents?wait=true', { role: 'review', scope: 'test', environmentId: id })
  assert.equal(started.body.isOk, true, JSON.stringify(started.body))
  const { args } = await w.waitCall(c => c.args[0] === '--session-id' && c.args.at(-1).includes('ENG-2'), 'environment reviewer')
  assert.ok(!args.join('\n').includes(QA_SECRET))
  assert.match(readFileSync(args[args.indexOf('--append-system-prompt-file') + 1], 'utf8'), /You test on the QA environment, which I picked\. BASE_URL is https:\/\/qa\.acme\.example\./)
  const { env } = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1], 'utf8'))
  const dir = env.DOMINUS_TEST_ENV
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  assert.ok(existsSync(join(dir, 'job.json')), 'the folder knows whose it is')
  assert.equal(readFileSync(env.PLAYWRIGHT_MCP_SECRETS_FILE, 'utf8'), `PASSWORD='${QA_SECRET}'\n`)
  const r = spawnSync(join(BIN, 'dominus-env'), ['--', 'bash', '-c', `[ "$PASSWORD" = ${QA_SECRET} ] && echo "in as $PASSWORD"`], { env: { ...process.env, ...env }, encoding: 'utf8' })
  assert.deepEqual([r.stdout, r.status], ['in as <PASSWORD>\n', 0])
})

test('an agent is pointed at an environment by its name in the chat, and only an agent can ask', async () => {
  const { id } = (await call('GET', '/v1/environments')).body.environments[0]
  const token = readFileSync(join(w.env.XDG_RUNTIME_DIR, 'agent-hub', 'mcp.token'), 'utf8').trim()
  const mcp = { authorization: `Bearer ${token}`, 'dominus-caller': String(w.monPid) }
  const use = async (body, /** @type {Record<string, string>} */ headers = mcp) => {
    const res = await d.call('POST', '/v1/environments/use', body, headers)
    assert.deepEqual(check('POST', '/v1/environments/use', res), [])
    return res
  }
  assert.equal((await use({ name: 'QA' }, {})).body.type, 'unknown-caller')
  const unknown = await use({ name: 'prod' })
  assert.deepEqual([unknown.status, unknown.body.title], [404, 'No environment is called prod. There are: QA.'])
  assert.equal((await use({})).status, 422)
  const secrets = join(w.env.XDG_CONFIG_HOME, 'dominus', 'environment-secrets.json')
  const saved = readFileSync(secrets, 'utf8')
  writeFileSync(secrets, '{}')
  const unreadable = await use({ name: 'qa' })
  writeFileSync(secrets, saved)
  assert.deepEqual([unreadable.status, unreadable.body.type], [409, 'unreadable'])
  const r = await use({ name: 'qa' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.match(r.body.instructions, /^You test on the QA environment/)
  assert.ok(!JSON.stringify(r.body).includes(QA_SECRET))
  const run = r.body.instructions.match(/dominus-env (--run [0-9a-f]{16}) --/)?.[1].split(' ')
  assert.ok(run, 'a session with no place for an environment is given its run')
  const ran = spawnSync(join(BIN, 'dominus-env'), [...run, '--', 'bash', '-c', `[ "$PASSWORD" = ${QA_SECRET} ] && echo "in as $PASSWORD"`], { env: { ...process.env, ...w.env }, encoding: 'utf8' })
  assert.deepEqual([ran.stdout, ran.status], ['in as <PASSWORD>\n', 0], ran.stderr)
  const worker = await call('POST', '/v1/tickets/ENG-2/agents?wait=true', { role: 'work', environmentId: id })
  assert.equal(worker.body.isOk, true, JSON.stringify(worker.body))
})
