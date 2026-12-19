import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { REPO } from '../harness.mjs'
import { check, operationOf, operations } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d
const called = new Set()
const model = () => join(w.env.DOMINUS_HOME, 'speech', 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8')

async function call(method, path, body, headers) {
  const res = await d.call(method, path, body, headers)
  called.add(`${method} ${operationOf(method, path).path}`)
  assert.deepEqual(check(method, path, res), [], `${method} ${path} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`)
  return res
}
const audio = (id, secs = 1) => call('POST', `/v1/dictation/sessions/${id}/audio`, Buffer.alloc(32_000 * secs), { 'content-type': 'audio/l16' })
const engines = () => {
  try {
    return execFileSync('pgrep', ['-f', `speech-engine.mjs ${model()}`], { encoding: 'utf8' }).trim().split('\n')
  } catch {
    return []
  }
}

before(async () => {
  w = await world()
  w.env.DOMINUS_HOME = join(w.root, 'dominus-home')
  w.env.DOMINUS_SPEECH_ENGINE = join(REPO, 'tests/fixtures/speech-engine.mjs')
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

test('off, nothing starts and no engine runs', async () => {
  assert.equal((await call('GET', '/v1/dictation')).body.isOn, false)
  const r = await call('POST', '/v1/dictation/sessions')
  assert.equal(r.status, 409)
  assert.match(r.body.type, /dictation-off/)
  assert.equal((await call('POST', '/v1/dictation/model')).status, 409)
  assert.deepEqual(engines(), [])
})

test('on with no model, starting says so', async () => {
  await d.call('PATCH', '/v1/settings', { 'dictation.on': true })
  const r = await call('POST', '/v1/dictation/sessions')
  assert.equal(r.status, 409)
  assert.match(r.body.type, /no-model/)
})

test('audio comes back as words while it arrives, and at the end', async () => {
  mkdirSync(model(), { recursive: true })
  for (const f of ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']) writeFileSync(join(model(), f), '')
  const { id } = (await call('POST', '/v1/dictation/sessions')).body
  assert.equal((await audio(id, 2)).status, 200)
  let said = ''
  for (let i = 0; i < 40 && !said; i++) {
    await sleep(100)
    said = (await audio(id, 0)).body.text
  }
  assert.match(said, /^open a work tree/)
  const end = await call('POST', `/v1/dictation/sessions/${id}/finish`)
  assert.match(end.body.text, /^open a work tree/)
  assert.equal((await audio(id)).status, 404)
})

test('misheard words are replaced only once that is turned on', async () => {
  const say = async () => {
    const { id } = (await call('POST', '/v1/dictation/sessions')).body
    await audio(id, 2)
    return (await call('POST', `/v1/dictation/sessions/${id}/finish`)).body.text
  }
  assert.match(await say(), /^open a work tree/)
  await d.call('PATCH', '/v1/settings', { 'dictation.replaceWords': true })
  assert.match(await say(), /^open a worktree/)
  await d.call('PATCH', '/v1/settings', { 'dictation.replaceWords': false })
})

test('a killed engine starts again for the next dictation, and dominusd stays up', async () => {
  const pid = (await call('GET', '/v1/health')).body.pid
  const [engine] = engines()
  assert.ok(engine)
  process.kill(Number(engine), 'SIGKILL')
  const { id } = (await call('POST', '/v1/dictation/sessions')).body
  await audio(id, 2)
  const end = await call('POST', `/v1/dictation/sessions/${id}/finish`)
  assert.ok([200, 502].includes(end.status))
  const again = (await call('POST', '/v1/dictation/sessions')).body.id
  await audio(again, 2)
  assert.equal((await call('POST', `/v1/dictation/sessions/${again}/finish`)).status, 200)
  assert.notEqual(engines()[0], engine)
  assert.equal((await call('GET', '/v1/health')).body.pid, pid)
})

test('a cancelled dictation takes no more audio', async () => {
  const { id } = (await call('POST', '/v1/dictation/sessions')).body
  assert.equal((await call('DELETE', `/v1/dictation/sessions/${id}`)).status, 204)
  assert.equal((await audio(id)).status, 404)
})

test('turning it off stops the engine', async () => {
  await d.call('PATCH', '/v1/settings', { 'dictation.on': false })
  for (let i = 0; i < 50 && engines().length; i++) await sleep(100)
  assert.deepEqual(engines(), [])
})

test('no log holds the words', () => {
  const dir = w.env.AGENT_HUB_LOG_DIR ?? join(w.env.XDG_STATE_HOME, 'agent-hub', 'logs')
  assert.match(readFileSync(join(dir, 'dominusd.log'), 'utf8'), /dictation finished/)
  for (const f of readdirSync(dir)) assert.doesNotMatch(readFileSync(join(dir, f), 'utf8'), /open a work/)
})

test('every dictation operation in the spec was called', () => {
  assert.deepEqual(operations.map(o => `${o.method} ${o.path}`).filter(k => k.includes('/v1/dictation') && !called.has(k)), [])
})
