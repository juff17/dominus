import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { REPO } from '../harness.mjs'
import { REPO_NAME, pullUrl } from '../fixtures/names.ts'
import { asker, until } from './ask.mjs'
import { nameOf, operations } from './openapi.mjs'
import { OLD_SCOPES } from './scopes.mjs'
import { world } from './world.mjs'

const JOBS = 'glab/projects_platform%2Fapi_pipelines_4510_jobs.json'

let w
let d
let call
let get
let post
let put

before(async () => {
  w = await world({ pushesTo: 'github.com/jd/gizmo' })
  d = await w.dominusd()
  ;({ call, get, post, put } = asker(d))
  assert.equal((await post('/v1/prs/refresh?wait=true')).status, 200)
  assert.equal((await post('/v1/tickets/refresh?wait=true')).status, 200)
})
after(async () => {
  await w?.close()
})

test('every old address is marked as going, and names the one to use', () => {
  const old = operations.filter(o => o.op.deprecated)
  assert.deepEqual(old.map(nameOf).sort(), Object.keys(OLD_SCOPES).sort())
  assert.deepEqual(old.filter(o => !/^Use `[A-Z]+ \/v1\//.test(o.op.description)).map(nameOf), [])
})

test('a session with no task starts', async () => {
  const r = await post('/v1/sessions?wait=true')
  assert.deepEqual([r.status, r.body.isOk], [200, true], r.body.message)
  await w.waitCall(c => c.args[0] === '--session-id' && c.args.at(-2) === '--settings', 'a session with no prompt')
})

test('seen, viewed and reviewed marks answer in their old words', async () => {
  assert.equal((await post('/v1/agents/s-done/seen')).status, 204)
  const file = join(w.root, 'projects', 'web', 'login.js')
  writeFileSync(file, 'export const path = "/"\n')
  const viewed = '/v1/agents/s-work/changes/viewed'
  assert.deepEqual((await put(viewed, { path: 'login.js' })).body, { path: 'login.js', viewed: true })
  assert.equal((await get('/v1/agents/s-work/changes')).body.files[0].viewed, true)
  assert.deepEqual((await put(viewed, { paths: ['login.js', 'login.js'], viewed: false })).body, { paths: ['login.js'], viewed: false })
  assert.equal((await get('/v1/agents/s-work/changes')).body.files[0].viewed, false)
  const refused = await Promise.all([{ path: '../api/x' }, {}, { path: null }, { path: 'login.js', base: '--output=/tmp/x' }, { paths: [] }, { path: 'login.js', paths: ['login.js'] }].map(async bad => (await put(viewed, bad)).status))
  assert.deepEqual(refused, Array(6).fill(422))
  assert.equal((await put('/v1/agents/nobody/changes/viewed', { path: 'x' })).status, 404)
})

test('a push’s viewed and reviewed marks too', async () => {
  const push = '/v1/proposals/1001-push-gizmo'
  const pushed = async () => (await get(`${push}/diff`)).body.files.find(f => f.path === 'log.js')
  assert.deepEqual((await put(`${push}/viewed`, { path: 'log.js' })).body, { path: 'log.js', viewed: true })
  assert.equal((await pushed()).viewed, true)
  assert.deepEqual((await put(`${push}/viewed`, { paths: ['log.js'], viewed: false })).body, { paths: ['log.js'], viewed: false })
  assert.equal((await pushed()).viewed, false)
  const log = join(w.root, 'projects', REPO_NAME, 'log.js')
  const kept = readFileSync(log, 'utf8')
  writeFileSync(log, 'changed since\n')
  try {
    assert.equal((await put(`${push}/viewed`, { path: 'log.js' })).status, 409)
  } finally {
    writeFileSync(log, kept)
  }
  assert.equal((await put('/v1/proposals/1002-reply-ci/viewed', { path: 'x' })).status, 422)
  assert.equal((await put('/v1/proposals/nope/viewed', { path: 'x' })).status, 404)

  assert.equal((await call('PATCH', '/v1/settings', { 'approvals.flags': true })).status, 200)
  w.box.write(join(w.env.XDG_STATE_HOME, 'agent-hub', 'flags', 's-mon.json'), { at: 1, files: {}, flags: [{ path: 'log.js', start: 1, end: 1, kind: 'rule', why: 'Logs a message', text: kept.trimEnd() }] })
  const flag = async () => (await pushed()).review.flags[0]
  const { id } = await flag()
  assert.deepEqual((await put(`${push}/flags/reviewed`, { id })).body, { id, reviewed: true })
  assert.equal((await flag()).isReviewed, true)
  assert.deepEqual((await put('/v1/agents/s-mon/flags/reviewed', { id, reviewed: false })).body, { id, reviewed: false })
  assert.equal((await flag()).isReviewed, false)
  const reviewed = async (at, body) => (await put(`${at}/flags/reviewed`, body)).status
  const all = await Promise.all([[push, { id: 'gone' }], ['/v1/agents/s-mon', { id: 'gone' }], [push, {}], ['/v1/agents/s-mon', {}], ['/v1/proposals/nope', { id }], ['/v1/agents/nobody', { id }]].map(([at, body]) => reviewed(at, body)))
  assert.deepEqual(all, [409, 409, 422, 422, 404, 404])
})

test('a shell, a past transcript and one agent’s diagrams', async () => {
  const { argv } = (await get('/v1/agents/s-perm/shell')).body
  assert.match(argv[3], /^desk-shell-/)
  assert.equal((await get('/v1/history/s-past/transcript')).body.turns[0].text, 'Done: it retries twice.')
  const last = (await get('/v1/history/s-past/transcript?limit=1')).body
  assert.equal(last.turns.length, 1)
  assert.ok(last.nextCursor)
  const before = (await get(`/v1/history/s-past/transcript?limit=1&cursor=${encodeURIComponent(last.nextCursor)}`)).body
  assert.equal(before.turns.length, 1)
  assert.notDeepEqual(before.turns, last.turns)
  assert.equal((await get('/v1/history/s-past/transcript?limit=x')).status, 422)
  const onBoard = await get('/v1/history/s-work/transcript')
  assert.deepEqual([onBoard.status, onBoard.body.type], [409, 'on-board'])
  assert.equal((await get('/v1/agents/s-done/diagrams')).body.diagrams.length, 1)
  assert.deepEqual((await get('/v1/agents/s-work/diagrams')).body.diagrams, [])
})

test('monitors on a PR and on a pipeline', async () => {
  const pr = await post('/v1/monitors/pr?wait=true', { prUrls: ['https://github.com/jd/dot-demo/pull/44'] })
  assert.equal(pr.body.isOk, true, pr.body.message)
  const { prs } = (await get('/v1/prs')).body
  const again = await post('/v1/monitors/pr', { prUrls: [prs.find(p => p.monitorKey).url] })
  assert.deepEqual([again.status, again.body.type], [409, 'watched'])
  assert.equal((await post('/v1/monitors/pr', { prUrls: [] })).status, 422)
  assert.equal((await post('/v1/monitors/pr', { prUrls: [pullUrl(999)] })).status, 404)
  const pipe = await post('/v1/monitors/pipeline?wait=true', { target: 'github.com/jd/dot-demo@main' })
  assert.equal(pipe.body.isOk, true, pipe.body.message)
  assert.equal((await post('/v1/monitors/pipeline', { target: 'main' })).status, 422)
})

test('a pipeline’s retry, cancel and run answer 200 with isOk false when they fail, as before', async () => {
  const { pipelines } = (await get('/v1/pipelines')).body
  const at = number => `/v1/pipelines/${encodeURIComponent(pipelines.find(x => x.forge === 'gl' && x.number === number).key)}`
  const act = async path => {
    const r = await post(`${path}?wait=true`)
    assert.equal(r.status, 200, path)
    return r.body
  }
  assert.deepEqual(await act(`${at(4512)}/jobs/9000/retry`).then(r => [r.isOk, r.message]), [true, 'Retried scan'])
  const moved = await act(`${at(4512)}/jobs/9003/retry`)
  assert.equal(moved.isOk, false)
  assert.match(moved.message, /notify changed since it was shown/)
  assert.equal((await act(`${at(4512)}/retry`)).isOk, false)
  const { jobs } = (await get(`${at(4510)}/jobs`)).body
  const running = jobs.find(j => j.can === 'cancel')
  assert.equal((await act(`${at(4510)}/jobs/${running.id}/cancel`)).message, `Canceled ${running.name}`)
  assert.equal((await act(`${at(4510)}/cancel`)).message, 'Canceled the pipeline on main')
  const gate = pipelines.find(x => x.forge === 'gl' && x.number === 4512).gates.find(g => g.name === 'deploy:prod-1')
  assert.equal((await act(`${at(4512)}/gates/${encodeURIComponent(gate.key)}/run`)).isOk, true)

  const all = JSON.parse(readFileSync(join(REPO, 'tests/fixtures/forge', JOBS), 'utf8'))
  const failing = all.map(j => ({ ...j, status: ['build', 'test'].includes(j.name) ? 'failed' : 'success' }))
  w.forgeSays(JOBS, failing)
  assert.equal((await act(`${at(4510)}/retry`)).isOk, true)
  w.forgeSays(`${JOBS}.err`, 'glab: 500 Internal Server Error\n')
  const failed = await Promise.all([`jobs/${running.id}/retry`, `jobs/${running.id}/cancel`, 'retry'].map(async what => (await post(`${at(4510)}/${what}`)).status))
  assert.deepEqual(failed, [502, 502, 502])
})

test('dismissing a pipeline and putting it back', async () => {
  const [{ key }] = (await get('/v1/pipelines')).body.pipelines
  const isListed = async () => (await get('/v1/pipelines')).body.pipelines.some(p => p.key === key)
  assert.equal((await post(`/v1/pipelines/${encodeURIComponent(key)}/dismiss`)).status, 204)
  assert.equal(await isListed(), false)
  assert.equal((await call('DELETE', `/v1/pipelines/${encodeURIComponent(key)}/dismiss`)).status, 204)
  assert.equal(await isListed(), true)
})

test('the Jira token’s move, a draft that was seen and an untrusted repo that is dropped', async () => {
  const none = await post('/v1/jira/keyring')
  assert.deepEqual([none.status, none.body.type], [409, 'no-token'])

  const draft = (await post('/v1/tickets/drafts', { ask: 'Limit the exports' })).body
  assert.equal((await post(`/v1/tickets/drafts/${draft.id}/seen`)).status, 204)

  const dir = join(w.root, 'projects', 'fresh')
  w.box.write(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(w.root, 'needs-trust.json'), JSON.stringify([dir]))
  await post('/v1/agents?wait=true', { folder: dir, prompt: 'look around', inWorktree: false })
  const held = await until('the start that waits', async () => (await get('/v1/snapshot')).body.untrusted[0])
  assert.equal((await post(`/v1/untrusted/${held.id}/dismiss`)).status, 204)
  assert.deepEqual((await get('/v1/snapshot')).body.untrusted, [])
})
