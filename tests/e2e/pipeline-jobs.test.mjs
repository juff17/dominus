import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { REPO } from '../harness.mjs'
import { check } from './openapi.mjs'
import { world } from './world.mjs'

const JOBS = 'glab/projects_platform%2Fapi_pipelines_4510_jobs.json'
let w
let d

before(async () => {
  w = await world()
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

const call = async (method, path, body) => {
  const r = await d.call(method, path, body)
  assert.deepEqual(check(method, path, r), [])
  return r
}
const get = path => call('GET', path)

test('a pipeline’s jobs: what each can do, its log, and retry and cancel', async () => {
  assert.equal((await d.call('POST', '/v1/prs/refresh?wait=true')).status, 200)
  const { pipelines } = (await get('/v1/pipelines')).body
  const at = number => `/v1/pipelines/${encodeURIComponent(pipelines.find(x => x.forge === 'gl' && x.number === number).key)}`
  const tagged = (await get(`${at(4512)}/jobs`)).body
  assert.deepEqual(tagged.jobs.map(j => [j.name, j.can]), [['build', 'again'], ['test', 'again'], ['scan', 'again'], ['deploy:prod-1', 'run'], ['deploy:prod-2', 'run'], ['notify', null]])
  assert.deepEqual([tagged.isLive, tagged.canRetryAll, tagged.jobs[3].isProduction], [false, false, true])
  const log = (await get(`${at(4512)}/jobs/9000/log`)).body
  assert.deepEqual(log.lines.at(-1), { text: 'ERROR: Job failed: exit code 1', isBad: true })
  assert.equal((await get(`${at(4512)}/jobs/1/log`)).status, 404)
  assert.equal((await get('/v1/pipelines/nope/jobs')).status, 404)

  const posted = () => w.calls('forge-calls').filter(c => c.includes('-X')).map(c => c.at(-1))
  const act = async (number, body) => (await call('POST', `${at(number)}/actions?wait=true`, body)).body
  const retried = await act(4512, { action: 'retry', jobId: '9000' })
  assert.deepEqual([retried.isOk, retried.message], [true, 'Retried scan'])
  assert.equal(posted().at(-1), 'projects/platform%2Fapi/jobs/9000/retry')
  assert.equal(JSON.stringify((await get('/v1/proposals')).body).includes('scan'), false, 'your own retry leaves nothing in Approvals')
  const before = posted().length
  const moved = await call('POST', `${at(4512)}/actions?wait=true`, { action: 'retry', jobId: '9003' })
  assert.deepEqual([moved.status, moved.body.type], [409, 'action-failed'], 'an action that fails says so in its status')
  assert.match(moved.body.title, /notify changed since it was shown/)
  assert.match((await act(4512, { action: 'retry' })).title, /changed since it was shown/)
  assert.equal(posted().length, before)

  const main = (await get(`${at(4510)}/jobs`)).body
  const running = main.jobs.find(j => j.can === 'cancel')
  assert.ok(main.isLive && running)
  assert.equal((await act(4510, { action: 'cancel', jobId: running.id })).message, `Canceled ${running.name}`)
  assert.equal((await act(4510, { action: 'cancel' })).message, 'Canceled the pipeline on main')
  assert.deepEqual(posted().slice(-2), [`projects/platform%2Fapi/jobs/${running.id}/cancel`, 'projects/platform%2Fapi/pipelines/4510/cancel'])
})

test('retry a whole pipeline: only once two jobs or more have failed', async () => {
  const jobs = JSON.parse(readFileSync(join(REPO, 'tests/fixtures/forge', JOBS), 'utf8'))
  const failing = names => jobs.map(j => ({ ...j, status: names.includes(j.name) ? 'failed' : 'success' }))
  const path = `/v1/pipelines/${encodeURIComponent((await get('/v1/pipelines')).body.pipelines.find(x => x.forge === 'gl' && x.number === 4510).key)}`
  const retried = () => w.calls('forge-calls').filter(c => c.includes('-X') && c.at(-1).endsWith('/pipelines/4510/retry')).length
  w.forgeSays(JOBS, failing(['build']))
  assert.equal((await get(`${path}/jobs`)).body.canRetryAll, false)
  assert.equal((await call('POST', `${path}/actions?wait=true`, { action: 'retry' })).status, 409)
  assert.equal(retried(), 0)
  w.forgeSays(JOBS, failing(['build', 'test']))
  const r = (await call('POST', `${path}/actions?wait=true`, { action: 'retry' })).body
  assert.deepEqual([r.isOk, r.message], [true, 'Retried the failed jobs on main'])
  assert.equal(retried(), 1)
})

test('a forge that doesn’t answer is a 502, and nothing is sent', async () => {
  const p = (await get('/v1/pipelines')).body.pipelines.find(x => x.forge === 'gl' && x.number === 4510)
  const path = `/v1/pipelines/${encodeURIComponent(p.key)}`
  const sent = () => w.calls('forge-calls').filter(c => c.includes('-X')).length
  const before = sent()
  for (const action of ['retry', 'cancel']) assert.equal((await call('POST', `${path}/actions`, { action, jobId: '1' })).status, 404, action)
  const job = (await get(`${path}/jobs`)).body.jobs[0].id
  w.forgeSays(`${JOBS}.err`, 'glab: 500 Internal Server Error\n')
  w.forgeSays(`glab/projects_platform%2Fapi_jobs_${job}_trace.txt.err`, 'glab: 500 Internal Server Error\n')
  for (const [method, what, body] of [['GET', 'jobs'], ['GET', `jobs/${job}/log`], ['POST', 'actions', { action: 'retry', jobId: job }], ['POST', 'actions', { action: 'cancel', jobId: job }], ['POST', 'actions', { action: 'retry' }]]) {
    const r = await call(method, `${path}/${what}`, body)
    assert.deepEqual([r.status, r.body.type], [502, 'forge-failed'], JSON.stringify(body ?? what))
  }
  assert.equal(sent(), before)
})

test('a cancel the forge turns down says so', async () => {
  const p = (await get('/v1/pipelines')).body.pipelines.find(x => x.forge === 'gl' && x.number === 4510)
  w.forgeSays('glab/projects_platform%2Fapi_pipelines_4510_cancel.json.err', 'glab: 403 Forbidden\n')
  const r = await call('POST', `/v1/pipelines/${encodeURIComponent(p.key)}/actions?wait=true`, { action: 'cancel' })
  assert.equal(r.status, 409)
  assert.match(r.body.title, /403 Forbidden/)
})

test('run a gate: the forge is told to run that job, and a gate that is gone is not found', async () => {
  const p = (await get('/v1/pipelines')).body.pipelines.find(x => x.forge === 'gl' && x.number === 4512)
  const gate = p.gates.find(g => g.name === 'deploy:prod-1')
  const run = gateKey => call('POST', `/v1/pipelines/${encodeURIComponent(p.key)}/actions?wait=true`, { action: 'run', gateKey })
  const sent = () => w.calls('forge-calls').filter(c => c.includes('-X')).map(c => c.at(-1))
  const before = sent()
  assert.equal((await run('nope')).status, 404)
  assert.deepEqual(sent(), before)
  const r = (await run(gate.key)).body
  assert.equal(r.isOk, true, r.message)
  assert.deepEqual(sent().slice(before.length), [`projects/platform%2Fapi/jobs/${gate.id}/play`])
})

test('a PR that is already watched isn’t watched twice', async () => {
  const watched = (await get('/v1/prs')).body.prs.find(p => p.monitorKey)
  const starts = () => w.calls('claude-calls').filter(c => c.args[0] === '--session-id').length
  const before = starts()
  const r = await call('POST', '/v1/monitors', { prUrls: [watched.url] })
  assert.deepEqual([r.status, r.body.type], [409, 'watched'])
  assert.equal(starts(), before)
})
