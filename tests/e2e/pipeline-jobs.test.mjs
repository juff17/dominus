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
  assert.equal((await d.call('GET', '/v1/prs?refresh=true')).status, 200)
  const { pipelines } = (await get('/v1/pipelines?refresh=true')).body
  const at = number => `/v1/pipelines/${encodeURIComponent(pipelines.find(x => x.forge === 'gl' && x.number === number).key)}`
  const tagged = (await get(`${at(4512)}/jobs`)).body
  assert.deepEqual(tagged.jobs.map(j => [j.name, j.can]), [['build', 'again'], ['test', 'again'], ['scan', 'again'], ['deploy:prod-1', 'run'], ['deploy:prod-2', 'run'], ['notify', null]])
  assert.deepEqual([tagged.isLive, tagged.canRetryAll, tagged.jobs[3].isProduction], [false, false, true])
  const log = (await get(`${at(4512)}/jobs/9000/log`)).body
  assert.deepEqual(log.lines.at(-1), { text: 'ERROR: Job failed: exit code 1', isBad: true })
  assert.equal((await get(`${at(4512)}/jobs/1/log`)).status, 404)
  assert.equal((await get('/v1/pipelines/nope/jobs')).status, 404)

  const posted = () => w.calls('forge-calls').filter(c => c.includes('-X')).map(c => c.at(-1))
  const act = async path => (await call('POST', `${path}?wait=true`)).body
  const retried = await act(`${at(4512)}/jobs/9000/retry`)
  assert.deepEqual([retried.isOk, retried.message], [true, 'Retried scan'])
  assert.equal(posted().at(-1), 'projects/platform%2Fapi/jobs/9000/retry')
  assert.equal((await get('/v1/proposal-records')).body.proposals.some(p => p.job?.name === 'scan'), false, 'your own retry leaves nothing in Approvals')
  const before = posted().length
  assert.match((await act(`${at(4512)}/jobs/9003/retry`)).message, /notify changed since it was shown/)
  assert.match((await act(`${at(4512)}/retry`)).message, /changed since it was shown/)
  assert.equal(posted().length, before)

  const main = (await get(`${at(4510)}/jobs`)).body
  const running = main.jobs.find(j => j.can === 'cancel')
  assert.ok(main.isLive && running)
  assert.equal((await act(`${at(4510)}/jobs/${running.id}/cancel`)).message, `Canceled ${running.name}`)
  assert.equal((await act(`${at(4510)}/cancel`)).message, 'Canceled the pipeline on main')
  assert.deepEqual(posted().slice(-2), [`projects/platform%2Fapi/jobs/${running.id}/cancel`, 'projects/platform%2Fapi/pipelines/4510/cancel'])
})

test('retry a whole pipeline: only once two jobs or more have failed', async () => {
  const jobs = JSON.parse(readFileSync(join(REPO, 'tests/fixtures/forge', JOBS), 'utf8'))
  const failing = names => jobs.map(j => ({ ...j, status: names.includes(j.name) ? 'failed' : 'success' }))
  const path = `/v1/pipelines/${encodeURIComponent((await get('/v1/pipelines')).body.pipelines.find(x => x.forge === 'gl' && x.number === 4510).key)}`
  const retried = () => w.calls('forge-calls').filter(c => c.includes('-X') && c.at(-1).endsWith('/pipelines/4510/retry')).length
  w.forgeSays(JOBS, failing(['build']))
  assert.equal((await get(`${path}/jobs`)).body.canRetryAll, false)
  assert.equal((await call('POST', `${path}/retry?wait=true`)).body.isOk, false)
  assert.equal(retried(), 0)
  w.forgeSays(JOBS, failing(['build', 'test']))
  const r = (await call('POST', `${path}/retry?wait=true`)).body
  assert.deepEqual([r.isOk, r.message], [true, 'Retried the failed jobs on main'])
  assert.equal(retried(), 1)
})

test('a forge that doesn’t answer is a 502, and nothing is sent', async () => {
  const p = (await get('/v1/pipelines')).body.pipelines.find(x => x.forge === 'gl' && x.number === 4510)
  const path = `/v1/pipelines/${encodeURIComponent(p.key)}`
  const sent = () => w.calls('forge-calls').filter(c => c.includes('-X')).length
  const before = sent()
  for (const what of ['jobs/1/retry', 'jobs/1/cancel']) assert.equal((await call('POST', `${path}/${what}`)).status, 404, what)
  const job = (await get(`${path}/jobs`)).body.jobs[0].id
  w.forgeSays(`${JOBS}.err`, 'glab: 500 Internal Server Error\n')
  w.forgeSays(`glab/projects_platform%2Fapi_jobs_${job}_trace.txt.err`, 'glab: 500 Internal Server Error\n')
  for (const [method, what] of [['GET', 'jobs'], ['GET', `jobs/${job}/log`], ['POST', `jobs/${job}/retry`], ['POST', `jobs/${job}/cancel`], ['POST', 'retry']]) {
    const r = await call(method, `${path}/${what}`)
    assert.deepEqual([r.status, r.body.type], [502, 'forge-failed'], what)
  }
  assert.equal(sent(), before)
})

test('a cancel the forge turns down says so', async () => {
  const p = (await get('/v1/pipelines')).body.pipelines.find(x => x.forge === 'gl' && x.number === 4510)
  w.forgeSays('glab/projects_platform%2Fapi_pipelines_4510_cancel.json.err', 'glab: 403 Forbidden\n')
  const r = (await call('POST', `/v1/pipelines/${encodeURIComponent(p.key)}/cancel?wait=true`)).body
  assert.equal(r.isOk, false)
  assert.match(r.message, /403 Forbidden/)
})

test('run a gate: the forge is told to run that job, and a gate that is gone is not found', async () => {
  const p = (await get('/v1/pipelines')).body.pipelines.find(x => x.forge === 'gl' && x.number === 4512)
  const gate = p.gates.find(g => g.name === 'deploy:prod-1')
  const path = `/v1/pipelines/${encodeURIComponent(p.key)}/gates`
  const sent = () => w.calls('forge-calls').filter(c => c.includes('-X')).map(c => c.at(-1))
  const before = sent()
  assert.equal((await call('POST', `${path}/nope/run?wait=true`)).status, 404)
  assert.deepEqual(sent(), before)
  const r = (await call('POST', `${path}/${encodeURIComponent(gate.key)}/run?wait=true`)).body
  assert.equal(r.isOk, true, r.message)
  assert.deepEqual(sent().slice(before.length), [`projects/platform%2Fapi/jobs/${gate.id}/play`])
})

test('a PR that is already watched isn’t watched twice, and a refresh that isn’t true or false is refused', async () => {
  const watched = (await get('/v1/prs')).body.prs.find(p => p.monitorKey)
  const starts = () => w.calls('claude-calls').filter(c => c.args[0] === '--session-id').length
  const before = starts()
  const r = await call('POST', '/v1/monitors/pr', { prUrls: [watched.url] })
  assert.deepEqual([r.status, r.body.type], [409, 'watched'])
  assert.equal(starts(), before)
  assert.equal((await get('/v1/pipelines?refresh=1')).status, 422)
})
