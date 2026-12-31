import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { REPO_NAME } from '../fixtures/names.ts'
import { asAgentOf, asker } from './ask.mjs'
import { world } from './world.mjs'

let w
let daemon
let api
let mcp

before(async () => {
  w = await world()
  daemon = await w.dominusd()
  api = asker(daemon)
  mcp = asAgentOf(w)
})
after(async () => {
  await w?.close()
})

const mine = (method, path, body) => api.call(method, path, body, mcp)
const fileOf = id => join(w.env.XDG_STATE_HOME, 'dominus', 'approvals', `${id}.json`)
const retries = () => w.calls('forge-calls').filter(c => c.includes('-X')).map(c => c.at(-1))
const flakyGate = async gate => {
  const rules = (await api.get('/v1/automations')).body.rules.filter(r => r.app === 'gitlab' && r.event === 'flaky')
  assert.ok(rules.length)
  assert.equal((await api.put('/v1/automations/gitlab/flaky', { rules: rules.map(r => ({ ...r, gate })) })).status, 200)
}

test('approve a push: the branch on the remote moves to the commit you saw, and not when it moved first', async () => {
  const remote = () => spawnSync('git', ['-C', w.origin, 'rev-parse', 'refs/heads/jd/sync-retry'], { encoding: 'utf8' }).stdout.trim()
  const move = sha => spawnSync('git', ['-C', join(w.root, 'projects', REPO_NAME), 'push', '-qf', 'origin', `${sha}:refs/heads/jd/sync-retry`])
  const approve = async () => (await api.post('/v1/proposals/1001-push-gizmo/approve?wait=true')).body
  assert.equal(remote(), w.shas.lease)
  move(w.shas.first)
  const late = await approve()
  assert.equal(late.isOk, false)
  assert.match(late.message, /Someone pushed to jd\/sync-retry/)
  assert.equal(remote(), w.shas.first, 'someone else’s push was overwritten')
  move(w.shas.lease)
  const r = await approve()
  assert.equal(r.isOk, true, r.message)
  assert.equal(remote(), w.shas.head)
  assert.equal((await api.get('/v1/proposals/1001-push-gizmo')).body.status, 'done')
})

test('self-approve: once you let agents, an agent sends its own proposal, one time, and only its own', async () => {
  await flakyGate('ask')
  const made = await mine('POST', '/v1/proposals', { kind: 'retry', pipelineUrl: 'https://gitlab.example.com/platform/api/-/pipelines/4512', job: { id: '9000', name: 'scan', stage: 'test' }, reason: 'The runner died' })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const { id } = made.body
  const early = await mine('POST', `/v1/proposals/${id}/self-approve`, {})
  assert.deepEqual([early.status, early.body.type], [403, 'policy'])

  await flakyGate('agent')
  w.box.write(fileOf('1010-retry-other'), { ...JSON.parse(readFileSync(fileOf(id), 'utf8')), id: '1010-retry-other', session: 's-work', claude_session: 's-work' })
  for (const what of ['self-approve', 'withdraw']) assert.equal((await mine('POST', `/v1/proposals/1010-retry-other/${what}`, what === 'withdraw' ? undefined : {})).status, 404, what)
  assert.deepEqual(retries(), [], 'a proposal went out that no one approved')
  assert.ok(existsSync(fileOf('1010-retry-other')))

  const sent = await mine('POST', `/v1/proposals/${id}/self-approve?wait=true`, {})
  assert.deepEqual([sent.status, sent.body.isOk], [200, true], sent.body.message)
  assert.deepEqual(retries(), ['projects/platform%2Fapi/jobs/9000/retry'])
  assert.equal((await api.get(`/v1/proposals/${id}`)).body.status, 'done')
  assert.equal((await api.get('/v1/approval-history')).body.approvals.find(a => a.id === id).by, 'agent')

  for (const what of ['self-approve', 'withdraw']) {
    const again = await mine('POST', `/v1/proposals/${id}/${what}`, what === 'withdraw' ? undefined : {})
    assert.deepEqual([again.status, again.body.type], [409, 'already-settled'], what)
  }
  assert.equal(retries().length, 1)
})

test('one being approved right now can’t be dismissed or withdrawn', async () => {
  const p = JSON.parse(readFileSync(fileOf('1006-comment-gizmo'), 'utf8'))
  writeFileSync(fileOf(p.id), JSON.stringify({ ...p, running: { at: Date.now(), pid: process.pid } }))
  for (const ask of [() => api.del(`/v1/proposals/${p.id}`), () => mine('POST', `/v1/proposals/${p.id}/withdraw`)]) {
    const r = await ask()
    assert.deepEqual([r.status, r.body.type], [409, 'running'])
  }
  assert.ok(existsSync(fileOf(p.id)))
  writeFileSync(fileOf(p.id), JSON.stringify(p))
  assert.equal((await api.del(`/v1/proposals/${p.id}`)).status, 204)
  assert.ok(!existsSync(fileOf(p.id)))
})

test('flags: off they are refused; on, a PR waits until its diff is checked, and the checked flags show', async () => {
  const worktree = join(w.root, 'projects', REPO_NAME)
  const git = (...args) => assert.equal(spawnSync('git', ['-C', worktree, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args]).status, 0, args.join(' '))
  git('switch', '-qc', 'jd/flagged')
  writeFileSync(join(worktree, 'limit.js'), 'export const limit = 100\nexport const window = 60\n')
  git('add', '.')
  git('commit', '-qm', 'Limit the exports')
  const flags = [{ path: 'limit.js', start: 1, kind: 'rule', why: 'Is 100 the agreed limit?' }, { path: 'sync.js', start: 1, kind: 'rule', why: 'Not in the diff' }]
  const saved = join(w.env.XDG_STATE_HOME, 'agent-hub', 'flags', 's-mon.json')

  const off = await mine('PUT', '/v1/flags', { worktree, flags })
  assert.deepEqual([off.status, off.body.type], [409, 'flags-off'])
  assert.ok(!existsSync(saved))

  await api.patch('/v1/settings', { 'approvals.flags': true })
  const open = () => mine('POST', '/v1/proposals', { kind: 'open', worktree, title: 'Limit the exports', body: 'x' })
  const early = await open()
  assert.deepEqual([early.status, early.body.type], [409, 'flags-needed'])
  assert.match(early.body.title, /limit\.js/)
  const nowhere = await mine('PUT', '/v1/flags', { worktree: w.root, flags })
  assert.deepEqual([nowhere.status, nowhere.body.type], [422, 'not-a-repo'])

  const r = await mine('PUT', '/v1/flags', { worktree, flags })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual([r.body.files, r.body.flags, r.body.added], [1, 1, []])
  assert.deepEqual(r.body.ignored, ['flags[1]: sync.js isn\'t in your diff'])
  const kept = JSON.parse(readFileSync(saved, 'utf8'))
  assert.deepEqual([Object.keys(kept.files), kept.flags], [['limit.js'], [{ path: 'limit.js', start: 1, end: 1, kind: 'rule', why: 'Is 100 the agreed limit?', text: 'export const limit = 100' }]])
  assert.notEqual((await open()).body.type, 'flags-needed')

  writeFileSync(join(worktree, 'limit.js'), 'export const limit = 200\n')
  assert.equal((await open()).body.type, 'flags-needed', 'a change after the check needs another')
  for (const path of ['/v1/agents/s-mon', '/v1/proposals/1002-reply-ci']) {
    assert.equal((await api.put(`${path}/marks`, { reviewed: {} })).status, 422)
    assert.equal((await api.put(`${path}/marks`, { reviewed: { flagId: 'gone' } })).status, 409)
  }
})

test('a stop waits for an approval that runs by itself, so it isn’t cut off part way', async () => {
  await flakyGate('auto')
  const sent = retries().length
  const made = await mine('POST', '/v1/proposals', { kind: 'retry', pipelineUrl: 'https://gitlab.example.com/platform/api/-/pipelines/4512', job: { id: '9000', name: 'scan', stage: 'test' }, reason: 'It died again' })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  await new Promise(resolve => {
    daemon.child.once('exit', resolve)
    daemon.child.kill('SIGTERM')
  })
  assert.equal(JSON.parse(readFileSync(fileOf(made.body.id), 'utf8')).status, 'done')
  assert.equal(retries().length, sent + 1)
})
