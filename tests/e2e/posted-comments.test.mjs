import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { check } from './openapi.mjs'
import { world } from './world.mjs'
import { pullUrl } from '../fixtures/names.ts'

const prUrl = pullUrl(77)
let w
let d
let mcp

async function call(method, path, body, headers) {
  const res = await d.call(method, path, body, headers)
  assert.deepEqual(check(method, path, res), [], `${method} ${path} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`)
  return res
}
const listed = () => call('GET', `/v1/posted-comments?prUrl=${encodeURIComponent(prUrl)}`, undefined, mcp)

before(async () => {
  w = await world()
  d = await w.dominusd()
  mcp = { authorization: `Bearer ${readFileSync(join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'mcp.token'), 'utf8').trim()}`, 'dominus-caller': String(w.monPid) }
})
after(async () => {
  await w?.close()
})

test('an agent reads a PR’s threads only once Dominus has posted a comment there', async () => {
  assert.deepEqual((await listed()).body, { comments: [] })
  assert.equal((await call('GET', '/v1/posted-comments?prUrl=x', undefined, mcp)).status, 422)
  assert.equal((await call('POST', '/v1/proposals/1006-comment-gizmo/approve?wait=true', {})).body.isOk, true)
  const sent = w.calls('forge-calls').filter(c => c.some(a => a.endsWith('/pulls/77/comments')))
  assert.equal(sent.length, 1)
  for (const field of ['POST', 'body=This retries a 4xx too. Retry 5xx only.', 'commit_id=abc1234', 'path=src/sync.js', 'side=RIGHT', 'line=4']) assert.ok(sent[0].includes(field), `${field} is not in ${JSON.stringify(sent[0])}`)
  const asked = await listed()
  assert.deepEqual([asked.status, asked.body.type], [422, 'forge-failed'])
  assert.match(asked.body.title, /gave no review threads for jd\/gizmo#77/)

  const note = (databaseId, body, mine) => ({ databaseId, body, url: `${prUrl}#discussion_r${databaseId}`, viewerDidAuthor: mine, author: { login: mine ? 'jd' : 'amy' }, reactions: { totalCount: 0 } })
  const thread = (...nodes) => ({ id: `T${nodes[0].databaseId}`, isResolved: false, path: 'src/sync.js', line: 4, comments: { nodes } })
  const nodes = [thread(note(7, 'This retries a 4xx too. Retry 5xx only.', true), note(8, 'Good catch.', false)), thread(note(9, 'Typed by hand.', true))]
  w.forgeSays('gh-graphql.json', { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: '' }, nodes } } } } })
  const { comments } = (await listed()).body
  assert.deepEqual(comments.map(c => [c.id, c.path, c.line, c.body, c.replies.length, c.canDelete, c.canResolve]), [['rc:7', 'src/sync.js', 4, 'This retries a 4xx too. Retry 5xx only.', 1, false, false]], 'only the one Dominus posted, and not to be taken back once someone answered')
})

test('taking a comment back needs its id and a reason, and deleting one takes no reply', async () => {
  const refused = async body => (await call('POST', '/v1/proposals', { prUrl, ...body }, mcp)).body.errors?.[0]?.field
  assert.equal(await refused({ kind: 'delete', context: 'Wrong.' }), 'commentId')
  assert.equal(await refused({ kind: 'delete', commentId: 'rc:1' }), 'context')
  assert.equal(await refused({ kind: 'delete', commentId: 'rc:1', context: 'Wrong.', body: 'x' }), 'body')
  assert.equal(await refused({ kind: 'resolve', commentId: 'rc:1', context: 'Old.' }), 'body')
})
