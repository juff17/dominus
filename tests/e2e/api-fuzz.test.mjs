import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { TOKENS, hiddenErrors, missing, problemsOf, round, sweep } from '../fuzz/api.mjs'
import { operations } from './openapi.mjs'

const SEED = 20261220
const SECRETS = { user: 'user-s3cret', mcp: 'mcp-s3cret' }
const CALLER = '4242'
const why = missing()
const skip = why && process.env.CI !== 'true' ? why : false

const json = { 'content-type': 'application/json' }
const problem = { 'content-type': 'application/problem+json' }
const refuse = (res, status, type = 'forbidden') => res.writeHead(status, problem).end(JSON.stringify({ type, title: 'No', status }))
const fine = res => res.writeHead(200, json).end('{"n":1}')

/** @type {Record<string, { scope: string, body?: boolean, stream?: boolean, answer: (res: import('node:http').ServerResponse, req: import('node:http').IncomingMessage) => void }>} */
const ROUTES = {
  'GET /v1/fine': { scope: 'read', answer: fine },
  'GET /v1/stream': {
    scope: 'read',
    stream: true,
    answer: res => {
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: 1\n\n')
    },
  },
  'GET /v1/broken': { scope: 'read', answer: res => refuse(res, 500) },
  'GET /v1/crash': { scope: 'read', answer: res => res.destroy() },
  'GET /v1/silent': { scope: 'read', answer: () => {} },
  'GET /v1/leaks-body': { scope: 'read', answer: res => res.writeHead(200, json).end(JSON.stringify({ n: 1, odd: SECRETS.mcp })) },
  'GET /v1/leaks-header': { scope: 'read', answer: res => res.writeHead(200, { ...json, 'x-odd': SECRETS.user }).end('{"n":1}') },
  'GET /v1/wrong-shape': { scope: 'read', answer: res => res.writeHead(200, json).end('{"n":"one"}') },
  'GET /v1/wrong-status': { scope: 'read', answer: res => res.writeHead(202, json).end('{"n":1}') },
  'GET /v1/wrong-type': { scope: 'read', answer: res => res.writeHead(200, { 'content-type': 'text/plain' }).end('one') },
  'POST /v1/takes-anything': { scope: 'act', body: true, answer: fine },
  'GET /v1/unknown-token': { scope: 'read', answer: res => refuse(res, 401) },
  'GET /v1/settings': { scope: 'admin', answer: fine },
  'GET /v1/not-bound': { scope: 'read', answer: res => refuse(res, 404) },
  'GET /v1/agents': { scope: 'read', answer: res => refuse(res, 403, 'unknown-caller') },
  'GET /v1/prs': { scope: 'read', answer: fine },
  'GET /v1/monitors': { scope: 'read', answer: (res, req) => (req.headers['dominus-caller'] === CALLER ? fine(res) : refuse(res, 403, 'unknown-caller')) },
}

const idOf = key => key.replace(/\W+/g, '-')

function specOf() {
  const no = { description: 'No', content: { 'application/problem+json': { schema: { type: 'object', required: ['type', 'title', 'status'] } } } }
  const counted = { type: 'object', required: ['n'], properties: { n: { type: 'integer' } } }
  const paths = {}
  for (const [key, r] of Object.entries(ROUTES)) {
    const [method, path] = key.split(' ')
    paths[path] = {
      [method.toLowerCase()]: {
        operationId: idOf(key),
        'x-scope': r.scope,
        ...(r.body ? { requestBody: { required: true, content: { 'application/json': { schema: counted } } } } : {}),
        responses: { 200: { description: 'Yes', content: r.stream ? { 'text/event-stream': { schema: { type: 'string' } } } : { 'application/json': { schema: counted } } }, 401: no, 403: no, 404: no, 422: no },
      },
    }
  }
  return { openapi: '3.1.0', info: { title: 'fake', version: '1' }, paths }
}

let dir
let server
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'dominus-fuzz-'))
  writeFileSync(join(dir, 'spec.json'), JSON.stringify(specOf()))
  server = createServer((req, res) => {
    req.resume()
    ROUTES[`${req.method} ${(req.url ?? '').split('?')[0]}`]?.answer(res, req)
  })
  await /** @type {Promise<void>} */ (new Promise(r => server.listen(join(dir, 'api.sock'), () => r())))
})
after(() => {
  server?.closeAllConnections()
  server?.close()
  if (dir) rmSync(dir, { recursive: true })
})

let sweeps = 0
async function ask(token, keys, seed = SEED) {
  const { isOk, output, sent } = await sweep({ dir: join(dir, `sweep-${++sweeps}`), socket: join(dir, 'api.sock'), secrets: SECRETS, caller: CALLER, token, seed, examples: 5, spec: join(dir, 'spec.json'), only: keys.map(idOf), seconds: 1 })
  const failures = new Map(output.split(/^_{3,} (?=[A-Z]+ \/)/m).slice(1).map(part => [part.split(/ _{3,}/)[0], part]))
  return { isOk, output, sent, failures }
}

test('a short fuzz sends every operation in each token state, and dominusd answers all of it as the spec says', { skip }, async () => {
  assert.equal(why, '')
  const ran = await round({ seed: SEED, examples: 3, phases: 'examples,fuzzing' })
  assert.deepEqual(ran.map(s => s.token), TOKENS)
  for (const s of ran) assert.deepEqual(s.problems, [], `${s.output}\nRun npm run fuzz:api -- --seed=${SEED}, fix each one, and pin it in tests/e2e/api-refusals.test.mjs`)
  const reached = Object.fromEntries(ran.map(s => [s.token, s.reached.length]))
  assert.ok(reached.mcp >= 15 && reached.user >= 60, `too few operations answered 2xx to fuzz anything: ${JSON.stringify(reached)}`)
  const all = operations.map(o => `${o.method} ${o.path}`)
  for (const s of ran.filter(x => x.token !== 'stranger')) assert.deepEqual(all.filter(x => !s.sent.some(([label]) => label === x)), [], `never sent: ${s.token}`)
})

test('a run fails on a 5xx, a crash, no answer, a leaked token, a wrong answer, an unknown good token and an invalid request that worked', { skip }, async () => {
  const want = {
    'GET /v1/broken': /Server error/,
    'GET /v1/silent': /timed? ?out|timeout/i,
    'GET /v1/leaks-body': /The answer holds a token/,
    'GET /v1/leaks-header': /The answer holds a token/,
    'GET /v1/wrong-shape': /violates schema/,
    'GET /v1/wrong-status': /Undocumented status code/,
    'GET /v1/wrong-type': /Undocumented Content-Type/,
    'POST /v1/takes-anything': /Schema-violating request accepted/,
    'GET /v1/unknown-token': /Did not know a good token/,
  }
  const [{ isOk, failures, output }, crash] = await Promise.all([ask('user', ['GET /v1/fine', 'GET /v1/stream', ...Object.keys(want)]), ask('user', ['GET /v1/crash'])])
  assert.equal(crash.isOk, false)
  assert.match(crash.failures.get('GET /v1/crash') ?? crash.output, /Connection aborted/)
  assert.equal(isOk, false)
  for (const [key, re] of Object.entries(want)) assert.match(failures.get(key) ?? `${key} did not fail:\n${output}`, re)
  assert.deepEqual([...failures.keys()].sort(), Object.keys(want).sort())
  assert.equal([SECRETS.user, SECRETS.mcp].some(s => output.includes(`Bearer ${s}`)), false)
})

test('a run fails on a token let through without the scope or the route, an unknown good caller, and a stranger let in', { skip }, async () => {
  const [mcp, none, stranger] = await Promise.all([ask('mcp', ['GET /v1/settings', 'GET /v1/not-bound', 'GET /v1/agents', 'GET /v1/prs', 'GET /v1/monitors']), ask('none', ['GET /v1/prs', 'GET /v1/unknown-token']), ask('stranger', ['GET /v1/prs', 'GET /v1/monitors'])])
  assert.match(mcp.failures.get('GET /v1/settings') ?? mcp.output, /Answered 200 to a token without the admin scope/)
  assert.match(mcp.failures.get('GET /v1/not-bound') ?? mcp.output, /Answered 404 to a token without the read scope or the route/)
  assert.match(mcp.failures.get('GET /v1/agents') ?? mcp.output, /Did not know a good caller/)
  assert.equal(mcp.failures.size, 3, mcp.output)
  assert.match(none.failures.get('GET /v1/prs') ?? none.output, /Answered 200 to a token without/)
  assert.equal(none.failures.size, 1, none.output)
  assert.match(stranger.failures.get('GET /v1/prs') ?? stranger.output, /Answered 200 to a caller that is no agent/)
  assert.equal(stranger.failures.size, 1, stranger.output)
  assert.equal([mcp, none, stranger].some(s => s.isOk), false)
})

test('what answers as the spec says passes, and the same seed finds the same failure', { skip }, async () => {
  const [good, first, again] = await Promise.all([ask('user', ['GET /v1/fine', 'GET /v1/stream']), ask('user', ['POST /v1/takes-anything']), ask('user', ['POST /v1/takes-anything'])])
  assert.equal(good.isOk, true, good.output)
  const requests = r => r.output.split('\n').filter(l => /^\s+curl /.test(l))
  assert.ok(requests(first).length)
  assert.deepEqual(requests(again), requests(first))
  assert.deepEqual(again.sent, first.sent)
})

test('a round fails on a failed sweep, a dead dominusd, a hidden error in its log, an operation never sent, or a token that gets nowhere', () => {
  const good = { token: 'user', isOk: true, sent: /** @type {[string, number][]} */ ([['GET /v1/a', 200]]), asked: ['GET /v1/a'] }
  assert.deepEqual(problemsOf(good), [])
  assert.match(problemsOf({ ...good, isOk: false }).join(), /Schemathesis failed/)
  assert.match(problemsOf({ ...good, died: 'SIGSEGV: ' }).join(), /dominusd exited SIGSEGV/)
  assert.match(problemsOf({ ...good, asked: ['GET /v1/a', 'GET /v1/new'] }).join(), /1 operations never answered, such as GET \/v1\/new/)
  assert.match(problemsOf({ ...good, sent: [['GET /v1/a', 403]] }).join(), /nothing answered 2xx/)
  const logs = join(dir, 'logs')
  assert.deepEqual(hiddenErrors(logs), ['dominusd wrote no log'])
  mkdirSync(logs)
  const bad = ['2026-12-26T00:00:00.000Z ERROR dominusd: request failed {"err":"x"}', '2026-12-26T00:00:00.000Z WARN hub: poll failed {"err":"TypeError: x"}']
  writeFileSync(join(logs, 'a.log'), ['2026-12-26T00:00:00.000Z INFO dominusd: started {}', ...bad].join('\n'))
  assert.deepEqual(hiddenErrors(logs), bad)
  assert.equal(problemsOf({ ...good, logged: bad }).length, 2)
})
