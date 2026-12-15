import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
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
  await call('POST', '/v1/proposals/1001-push-gad/approve?wait=true', { drop: [w.shas.head] })
  await call('POST', '/v1/proposals/1003-retry/reject', {})
  await call('POST', '/v1/proposals/1004-push-fail/approve?wait=true', {})
  assert.equal((await call('DELETE', '/v1/proposals/1004-push-fail')).status, 204)

  const { approvals, total } = await history()
  assert.equal(total, was.total + 4)
  assert.deepEqual(approvals.slice(0, 4).map(a => [a.id, a.outcome, a.by]), [
    ['1004-push-fail', 'failed', 'user'],
    ['1003-retry', 'rejected', 'user'],
    ['1001-push-gad', 'handed', 'user'],
    ['1002-reply-ci', 'done', 'user'],
  ])
  const [, , push, reply] = approvals
  assert.deepEqual([reply.body, reply.isEdited, reply.message], ['Cached per branch now.', true, 'Posted the reply to @amy'])
  assert.deepEqual(push.commits.filter(c => c.isDropped).map(c => c.sha), [w.shas.head])

  assert.deepEqual((await history('?q=CACHED%20per')).approvals.map(a => a.id), ['1002-reply-ci'])
  const one = await history('?limit=1')
  assert.deepEqual([one.approvals.length, one.total], [1, total])
})
