import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TOKENS, operations, requestFor } from '../fuzz/api-cases.mjs'
import { fuzz, judge } from '../fuzz/api.mjs'
import { rng } from '../fuzz/rng.mjs'

const SEED = 20261220
const ctx = { ids: ['1001-push-gad'], idsUnder: () => ['1001-push-gad'], places: ['/no/such/folder'] }
const caseOf = (key, token, o = {}) => requestFor(rng(SEED), operations.find(x => `${x.method} ${x.path}` === key), token, ctx, { isTame: true, ...o })
const answer = (status, body, head = '') => ({ status, type: status >= 400 ? 'application/problem+json' : 'application/json', raw: Buffer.from(JSON.stringify(body)), body, head })
const refusal = status => answer(status, { type: 'x', title: 'No', status })

test('a short fuzz sends every operation with each token, and dominusd answers all of it as the spec says', async () => {
  const { found, sent, worked } = await fuzz({ seed: SEED, cases: 300 })
  assert.deepEqual(found, [], `Run npm run fuzz:api -- --seed=${SEED} --cases=300 to see these, fix each one, and pin it in tests/e2e/api-refusals.test.mjs`)
  assert.ok(worked.mcp > 40 && worked.user > 150, `too little got through to fuzz anything: ${JSON.stringify(worked)}`)
  const all = TOKENS.flatMap(t => operations.map(o => `${t} ${o.method} ${o.path}`))
  assert.deepEqual(all.filter(x => !sent.has(x)), [], 'never sent')
})

test('the fuzzer fails a scope that lets a token through, a crash, a leak, a wrong shape and an invalid request that worked', () => {
  const approve = caseOf('POST /v1/proposals/{proposalId}/approve', 'mcp', { spelling: 2 })
  assert.deepEqual(judge(approve, refusal(403), []), [])
  assert.match(judge(approve, refusal(404), []).join(), /404 to a token without the approve scope/)
  const close = caseOf('POST /v1/agents/{agentId}/close', 'mcp')
  assert.match(judge(close, refusal(404), []).join(), /404 to a token/, 'a route left out of BOUND_ROUTES')
  assert.deepEqual(judge({ ...caseOf('GET /v1/proposals/{proposalId}/diff', 'mcp'), path: '/v1/proposals/x%2Fdiff' }, refusal(404), []), [], 'the proposal named x/diff, which it may ask for')
  const read = caseOf('GET /v1/proposals', 'mcp')
  assert.match(judge(read, answer(403, { type: 'unknown-caller', title: 'No', status: 403 }), []).join(), /good caller/)
  assert.match(judge(read, refusal(401), []).join(), /good token/)
  assert.match(judge({ ...read, headers: { 'dominus-caller': '0' } }, answer(200, { proposals: [] }), []).join(), /no agent/)
  const health = caseOf('GET /v1/health', 'none')
  const up = { version: '1', build: 'x', pid: 1, agentdAt: 1, streams: 0, mcpPort: null }
  assert.deepEqual(judge(health, answer(200, up), ['s3cret']), [])
  assert.match(judge(health, answer(200, up, 'x-odd: s3cret'), ['s3cret']).join(), /holds a token/)
  assert.match(judge(health, answer(200, { ...up, build: 's3cret' }), ['s3cret']).join(), /holds a token/)
  assert.match(judge(health, answer(200, { ...up, pid: 'one' }), []).join(), /pid: string is not integer/)
  assert.match(judge(health, refusal(500), []).join(), /answered 500/)
  assert.match(judge({ ...health, isBad: true }, answer(200, up), []).join(), /invalid/)
})
