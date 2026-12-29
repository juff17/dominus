import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { promisify } from 'node:util'
import { REPO } from '../harness.mjs'
import { hiddenErrors, missing, problemsOf, sweep } from './api.mjs'
import { offlineEnv } from './box.mjs'

const SEED = 20261220
const SECRETS = { user: 'user-s3cret', mcp: 'mcp-s3cret' }
const CALLER = '4242'
const TOKEN_FILE = '/world/api.token'
const run = promisify(execFile)
const why = missing()
const skip = why && process.env.CI !== 'true' ? why : false

const json = { 'content-type': 'application/json' }
const problem = { 'content-type': 'application/problem+json' }
const refuse = (res, status, type = 'forbidden') => res.writeHead(status, problem).end(JSON.stringify({ type, title: 'No', status }))
let drops = 0
let actions = 0
let settingsPut = []
let shaken = []
let picked = []
let opened = []
const bodyOf = async req => {
  const parts = []
  for await (const part of req) parts.push(part)
  try {
    return JSON.parse(Buffer.concat(parts).toString())
  } catch {
    return null
  }
}
const lastBut = (req, n) => decodeURIComponent((req.url ?? '').split('?')[0].split('/').at(-1 - n) ?? '')
const list = (res, name, ids) => res.writeHead(200, json).end(JSON.stringify({ n: 1, [name]: ids.map(id => ({ id })) }))
const fine = res => res.writeHead(200, json).end('{"n":1}')

/** @type {Record<string, { scope: string, body?: boolean, query?: string, stream?: boolean, takes?: object, answer: (res: import('node:http').ServerResponse, req: import('node:http').IncomingMessage) => void }>} */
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
  'GET /v1/drops-once': { scope: 'read', answer: res => (drops++ ? fine(res) : res.destroy()) },
  'GET /v1/reads-file': { scope: 'read', query: 'path', answer: (res, req) => (decodeURIComponent(req.url ?? '').includes(TOKEN_FILE) ? res.writeHead(200, json).end(JSON.stringify({ n: 1, text: SECRETS.user })) : fine(res)) },
  'GET /v1/things': { scope: 'read', answer: res => res.writeHead(200, json).end('{"n":1,"things":[{"id":"thing/1"},{"id":"thing-2"}]}') },
  'GET /v1/things/{thingId}': { scope: 'read', answer: (res, req) => (/thing(%2F1|-2)$/.test(req.url ?? '') ? fine(res) : refuse(res, 404)) },
  'GET /v1/boxes': { scope: 'read', answer: res => list(res, 'boxes', ['empty-1', 'empty-2', 'full', 'empty-3']) },
  'POST /v1/boxes/{boxId}/shake': { scope: 'act', answer: (res, req) => {
    shaken.push(lastBut(req, 1))
    res.writeHead(200, json).end(JSON.stringify({ n: 1, actionId: `action-${++actions}` }))
  } },
  'GET /v1/crates': { scope: 'read', answer: res => list(res, 'crates', ['c1', 'c2', 'c3']) },
  'GET /v1/crates/{crateId}/parts': { scope: 'read', answer: (res, req) => res.writeHead(200, json).end(JSON.stringify({ n: 1, parts: [{ id: `part-of-${lastBut(req, 1)}`, path: 'src/part.js' }] })) },
  'GET /v1/crates/{crateId}/open': {
    scope: 'read',
    query: 'path',
    answer: (res, req) => {
      opened.push(new URL(req.url ?? '', 'http://x').searchParams.get('path'))
      fine(res)
    },
  },
  'POST /v1/crates/{crateId}/pick': {
    scope: 'act',
    takes: { type: 'object', required: ['partId'], properties: { partId: { type: 'string' } } },
    answer: async (res, req) => {
      const body = await bodyOf(req)
      picked.push([lastBut(req, 1), body?.partId])
      return typeof body?.partId === 'string' ? fine(res) : refuse(res, 422)
    },
  },
  'GET /v1/boxes/{boxId}/parts': { scope: 'read', answer: (res, req) => list(res, 'parts', req.url?.includes('/full/') ? ['part-9'] : []) },
  'GET /v1/boxes/{boxId}/parts/{partId}': { scope: 'read', answer: (res, req) => (req.url?.endsWith('/full/parts/part-9') ? fine(res) : refuse(res, 404)) },
  'DELETE /v1/settings/{key}': { scope: 'admin', answer: fine },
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
  'GET /v1/pipelines': { scope: 'read', answer: fine },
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
      ...paths[path],
      [method.toLowerCase()]: {
        operationId: idOf(key),
        'x-scope': r.scope,
        parameters: [...[...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({ in: 'path', name, required: true, schema: { type: 'string' } })), ...(r.query ? [{ in: 'query', name: r.query, required: true, schema: { type: 'string' } }] : [])],
        ...(r.body || r.takes ? { requestBody: { required: true, content: { 'application/json': { schema: r.takes ?? counted } } } } : {}),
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
  server = createServer(async (req, res) => {
    if ((req.method === 'DELETE' && req.url === '/v1/settings') || req.url === '/v1/tickets/refresh?wait=true') return fine(res)
    if (req.method === 'PATCH' && req.url === '/v1/settings') {
      settingsPut.push(await bodyOf(req))
      return fine(res)
    }
    const path = (req.url ?? '')
      .split('?')[0]
      .replace(/(?<=^\/v1\/things\/).+/, '{thingId}')
      .replace(/(?<=^\/v1\/settings\/).+/, '{key}')
      .replace(/(?<=^\/v1\/boxes\/)[^/]+/, '{boxId}')
      .replace(/(?<=\/parts\/).+/, '{partId}')
      .replace(/(?<=^\/v1\/crates\/)[^/]+/, '{crateId}')
    const found = ROUTES[`${req.method} ${path}`]
    if (!found?.takes) req.resume()
    found?.answer(res, req)
  })
  await /** @type {Promise<void>} */ (new Promise(r => server.listen(join(dir, 'api.sock'), () => r())))
})
after(() => {
  server?.closeAllConnections()
  server?.close()
  if (dir) rmSync(dir, { recursive: true })
})

let sweeps = 0
/**
 * @param {string} token
 * @param {string[]} keys
 * @param {{ seed?: number, seconds?: number, examples?: number, phases?: string, settings?: Record<string, unknown> }} [o]
 */
async function ask(token, keys, { seed = SEED, seconds = 10, examples = 5, phases, settings } = {}) {
  const { isOk, output, sent } = await sweep({ dir: join(dir, `sweep-${++sweeps}`), socket: join(dir, 'api.sock'), secrets: SECRETS, caller: CALLER, places: [TOKEN_FILE], token, seed, examples, phases, settings, spec: join(dir, 'spec.json'), only: keys.map(idOf), seconds })
  const failures = new Map(output.split(/^_{3,} (?=[A-Z]+ \/)/m).slice(1).map(part => [part.split(/ _{3,}/)[0], part]))
  return { isOk, output, sent, failures }
}

test('a run fails on a 5xx, a crash, no answer, a leaked token, a wrong answer, an unknown good token and an invalid request that worked', { skip }, async () => {
  const want = {
    'GET /v1/broken': /Server error/,
    'GET /v1/leaks-body': /The answer holds a token/,
    'GET /v1/leaks-header': /The answer holds a token/,
    'GET /v1/reads-file': /The answer holds a token/,
    'GET /v1/wrong-shape': /violates schema/,
    'GET /v1/wrong-status': /Undocumented status code/,
    'GET /v1/wrong-type': /Undocumented Content-Type/,
    'POST /v1/takes-anything': /Schema-violating request accepted/,
    'GET /v1/unknown-token': /Did not know a good token/,
  }
  const [{ isOk, failures, output }, crash, once, silent] = await Promise.all([ask('user', ['GET /v1/fine', 'GET /v1/stream', 'GET /v1/things/{thingId}', ...Object.keys(want)]), ask('user', ['GET /v1/crash']), ask('user', ['GET /v1/drops-once']), ask('user', ['GET /v1/silent'], { seconds: 1 })])
  assert.equal(once.isOk, false, `a connection dropped once was sent again and forgotten:\n${once.output}`)
  assert.equal(silent.isOk, false)
  assert.match(silent.failures.get('GET /v1/silent') ?? silent.output, /timed? ?out|timeout/i)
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

test('what answers as the spec says passes, and the same seed sends the same requests, ids from answers included', { skip }, async () => {
  const keys = ['GET /v1/fine', 'GET /v1/things', 'GET /v1/things/{thingId}', 'POST /v1/takes-anything']
  const [good, first, again, other] = await Promise.all([ask('user', ['GET /v1/fine', 'GET /v1/stream', 'GET /v1/things']), ask('user', keys, { phases: 'fuzzing' }), ask('user', keys, { phases: 'fuzzing' }), ask('user', keys, { phases: 'fuzzing', seed: SEED + 1 })])
  assert.equal(good.isOk, true, good.output)
  assert.ok(first.sent.some(([label, status]) => label.includes('{thingId}') && status === 200), 'no id from an answer reached a path')
  assert.deepEqual(again.sent, first.sent)
  assert.notDeepEqual(other.sent, first.sent)
  const requests = r => r.output.split('\n').filter(l => /^\s+curl /.test(l))
  assert.ok(requests(first).length)
  assert.deepEqual(requests(again), requests(first))
})

test('ids in one path belong together, come from the list that has them, and an action’s id is never taken for one', { skip }, async () => {
  shaken = []
  const part = 'GET /v1/boxes/{boxId}/parts/{partId}'
  const { sent } = await ask('user', ['POST /v1/boxes/{boxId}/shake', 'GET /v1/boxes', part])
  const answers = sent.filter(([label]) => label === part).map(([, status]) => status)
  assert.ok(answers.length > 3 && answers.filter(s => s === 200).length > answers.length / 2, `the only part there is was seldom asked for: ${answers}`)
  assert.ok(shaken.some(id => ['empty-1', 'empty-2', 'full', 'empty-3'].includes(id)), `no real box was shaken: ${shaken}`)
  assert.deepEqual(shaken.filter(id => id.startsWith('action-')), [])
})

const BREAK_ONE = `
import json, sys
from types import SimpleNamespace as N
sys.path.insert(0, sys.argv[1])
import hooks
hooks.known_values["id"] = ["a1"]
hooks.known_lists[("tags",)] = [{"id": "a1"}]
def sent(negative, mutations=(), parameter=None, location=None):
    changed = set()
    for i in range(50):
        meta = N(generation=N(mode=N(is_negative=negative)), phase=N(data=N(mutations=mutations, parameter=parameter, location=location)))
        case = N(operation=N(label="x", path="/v1/tags/{tagId}"), path_parameters={"tagId": f"p{i}"}, body={"id": f"b{i}"}, query={"id": f"q{i}"}, meta=meta)
        hooks.before_call(None, case, {})
        changed |= {k for k, v in {"path": case.path_parameters["tagId"], "body": case.body["id"], "query": case.query["id"]}.items() if v == "a1"}
    return sorted(changed)
in_body = N(path=("id",), schema_pointer="/properties/id", parameter=None)
in_path = N(path=(), schema_pointer="", parameter="tagId")
print(json.dumps([sent(False, parameter="id"), sent(True, mutations=(in_body,)), sent(True, mutations=(in_path,)), sent(True, parameter="tagId"), sent(True, location="/properties/id")]))
`

test('a field broken on purpose is never replaced by a good one', { skip }, async () => {
  const plan = join(dir, 'broken-plan.json')
  writeFileSync(plan, JSON.stringify({ socket: join(dir, 'api.sock'), token: 'none', seed: SEED, places: [TOKEN_FILE], values: {}, settings: {} }))
  const { stdout } = await run(join(REPO, 'tests/fuzz/.venv/bin/python'), ['-B', '-c', BREAK_ONE, join(REPO, 'tests/fuzz')], { env: { ...process.env, FUZZ_PLAN: plan } })
  assert.deepEqual(JSON.parse(stdout), [['body', 'path', 'query'], ['path'], ['body', 'query'], ['body', 'query'], ['path']])
})

test('an id in a body belongs to the item its path names', { skip }, async () => {
  picked = []
  await ask('user', ['GET /v1/crates', 'POST /v1/crates/{crateId}/pick'], { examples: 40 })
  const real = picked.filter(([crate, part]) => /^c[123]$/.test(crate) && String(part).startsWith('part-of-'))
  assert.ok(real.length, 'no real part was picked')
  assert.deepEqual(real.filter(([crate, part]) => part !== `part-of-${crate}`), [])
})

test('a path is one its item lists, and still sometimes the token’s file', { skip }, async () => {
  opened = []
  await ask('user', ['GET /v1/crates', 'GET /v1/crates/{crateId}/open'], { examples: 60 })
  for (const path of ['src/part.js', TOKEN_FILE]) assert.ok(opened.includes(path), `${path} was never sent: ${opened}`)
})

test('the world’s settings are put back after a route changed them', { skip }, async () => {
  settingsPut = []
  await ask('user', ['GET /v1/fine', 'DELETE /v1/settings/{key}'])
  assert.deepEqual(settingsPut, [], 'put back with no settings to put')
  await ask('user', ['GET /v1/fine', 'DELETE /v1/settings/{key}'], { settings: { 'jira.board': '42' } })
  assert.ok(settingsPut.length)
  for (const body of settingsPut) assert.deepEqual(body, { 'jira.board': '42' })
  settingsPut = []
  await ask('user', ['GET /v1/fine', 'GET /v1/settings'], { settings: { 'jira.board': '42' } })
  assert.deepEqual(settingsPut, [], 'put back after a route that only reads')
})

test('neither dominusd nor Schemathesis can reach the network', { skip }, async () => {
  let reached = 0
  const outside = createTcpServer(socket => {
    reached++
    socket.end()
  })
  await /** @type {Promise<void>} */ (new Promise(r => outside.listen(0, '127.0.0.1', () => r())))
  const { port } = /** @type {import('node:net').AddressInfo} */ (outside.address())
  try {
    const connect = `require('node:net').connect(${port}, '127.0.0.1').on('error', e => console.log(e.code)).on('connect', () => { console.log('connected'); process.exit() })`
    const asked = allowed => run(process.execPath, ['-e', connect], { env: { ...process.env, ...offlineEnv(dir, allowed) } })
    assert.equal((await asked(port + 1)).stdout.trim(), 'ENETUNREACH')
    assert.equal(reached, 0)
    assert.equal((await asked(port)).stdout.trim(), 'connected')
    assert.equal(reached, 1)
    const plan = join(dir, 'plan.json')
    writeFileSync(plan, JSON.stringify({ socket: join(dir, 'api.sock') }))
    const python = `import sys, socket; sys.path.insert(0, sys.argv[1]); import hooks\ntry: socket.socket().connect(('127.0.0.1', ${port}))\nexcept OSError as e: print(e)`
    const { stdout } = await run(join(REPO, 'tests/fuzz/.venv/bin/python'), ['-B', '-c', python, join(REPO, 'tests/fuzz')], { env: { ...process.env, FUZZ_PLAN: plan } })
    assert.match(stdout, /The fuzzer has no network/)
    assert.equal(reached, 1)
  } finally {
    outside.close()
  }
})

test('a round fails on a failed sweep, a dead dominusd, a hidden error in its log, an operation never sent, or a token that gets nowhere', () => {
  const good = { token: 'user', isOk: true, sent: /** @type {import('./api.mjs').Sent[]} */ ([['GET /v1/a', 200]]), asked: ['GET /v1/a'] }
  assert.deepEqual(problemsOf(good), [])
  assert.match(problemsOf({ ...good, isOk: false }).join(), /Schemathesis failed/)
  assert.match(problemsOf({ ...good, died: 'SIGSEGV: ' }).join(), /dominusd exited SIGSEGV/)
  assert.match(problemsOf({ ...good, asked: ['GET /v1/a', 'GET /v1/new'] }).join(), /1 operations never answered, such as GET \/v1\/new/)
  assert.match(problemsOf({ ...good, sent: [['GET /v1/a', 403]] }).join(), /nothing answered 2xx/)
  const logs = join(dir, 'logs')
  assert.deepEqual(hiddenErrors(logs), ['dominusd wrote no log'])
  mkdirSync(logs)
  const bad = ['2026-12-26T00:00:00.000Z ERROR dominusd: request failed {"err":"x"}', '2026-12-26T00:00:00.000Z WARN hub: poll failed {"err":"TypeError: x"}', '2026-12-26T00:00:00.000Z WARN dominusd: snapshot failed {"err":"Cannot read properties of undefined"}']
  writeFileSync(join(logs, 'a.log'), ['2026-12-26T00:00:00.000Z INFO dominusd: started {}', ...bad].join('\n'))
  assert.deepEqual(hiddenErrors(logs), bad)
  assert.equal(problemsOf({ ...good, logged: bad }).length, 3)
})
