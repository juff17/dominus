import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { check } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d

async function call(method, path, body) {
  const res = await d.call(method, path, body)
  assert.deepEqual(check(method, path, res), [], `${method} ${path} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`)
  return res
}
const history = async (query = '') => (await call('GET', `/v1/approval-history${query}`)).body

before(async () => {
  w = await world()
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

test('the approval history starts with what settled before it, and each settle adds one, newest first', async () => {
  const was = await history()
  assert.deepEqual(was.approvals.map(a => [a.id, a.outcome]), [['1005-jira-handed', 'handed']])
  await call('POST', '/v1/proposals/1002-reply-ci/approve?wait=true', { body: 'Cached per branch now.' })
  await call('POST', '/v1/proposals/1001-push-gizmo/approve?wait=true', { drop: [w.shas.head] })
  await call('POST', '/v1/proposals/1003-retry/reject', {})
  await call('POST', '/v1/proposals/1004-push-fail/approve?wait=true', {})
  assert.equal((await call('DELETE', '/v1/proposals/1004-push-fail')).status, 204)

  const { approvals, total } = await history()
  assert.equal(total, was.total + 4)
  assert.deepEqual(approvals.slice(0, 4).map(a => [a.id, a.outcome, a.by]), [
    ['1004-push-fail', 'failed', 'user'],
    ['1003-retry', 'rejected', 'user'],
    ['1001-push-gizmo', 'handed', 'user'],
    ['1002-reply-ci', 'done', 'user'],
  ])
  const [, , push, reply] = approvals
  assert.deepEqual([reply.body, reply.isEdited, reply.message], ['Cached per branch now.', true, 'Posted the reply to @amy'])
  assert.deepEqual(push.commits.filter(c => c.isDropped).map(c => c.sha), [w.shas.head])

  assert.deepEqual((await history('?q=CACHED%20per')).approvals.map(a => a.id), ['1002-reply-ci'])
  const one = await history('?limit=1')
  assert.deepEqual([one.approvals.length, one.total], [1, total])
})

test("a past agent's links name the ticket it was started on, and an unknown one has none", async () => {
  let r = await call('GET', '/v1/history/s-past/links')
  for (let tries = 0; r.status !== 200 && tries < 100; tries++) {
    await sleep(100)
    r = await call('GET', '/v1/history/s-past/links')
  }
  const links = r.body
  assert.deepEqual([links.prs, links.tickets.map(x => x.key)], [[], ['AB-61']])
  assert.match(links.tickets[0].url, /\/browse\/AB-61$/)
  assert.equal((await call('GET', '/v1/history/nobody/links')).status, 404)
})
