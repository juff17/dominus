import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { check } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d

before(async () => {
  w = await world()
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

const call = async (method, path) => {
  const r = await d.call(method, path)
  assert.deepEqual(check(method, path, r), [])
  return r
}
const get = path => call('GET', path)

test('a pipeline’s jobs: what each can do, its log, and retry and cancel', async () => {
  assert.equal((await d.call('GET', '/v1/prs?refresh=true')).status, 200)
  const { pipelines } = (await get('/v1/pipelines?refresh=true')).body
  const at = number => `/v1/pipelines/${encodeURIComponent(pipelines.find(x => x.forge === 'gl' && x.number === number).key)}`
  const tagged = (await get(`${at(4512)}/jobs`)).body
  assert.deepEqual(tagged.jobs.map(j => [j.name, j.can]), [['build', 'again'], ['test', 'again'], ['scan', 'again'], ['deploy:prod-eu', 'run'], ['deploy:prod-us', 'run'], ['notify', null]])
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
