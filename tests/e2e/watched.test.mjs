import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { GH_URL, box, fixture } from '../../backend/services/monitors/watchers/fixtures/box.ts'
import { noteId, writeNote } from '../../backend/services/workspace/notes.ts'
import { rulesWith } from '../../backend/settings/rule-fixtures.test.ts'
import { CLONE_URL, pullUrl } from '../fixtures/names.ts'
import { CONF } from '../harness.mjs'
import { asker } from './ask.mjs'
import { world } from './world.mjs'

const PR = 'github.com/jd/gizmo#77'
const HEAD = 'a'.repeat(40)
let w
let api
let call

before(async () => {
  w = await world()
  const settings = JSON.parse(readFileSync(w.env.AGENT_HUB_SETTINGS, 'utf8'))
  w.box.settings({ ...settings, automations: rulesWith({ 'github-after-monitored-follow': { isOn: true, gate: 'ask' } }) })
  api = asker(await w.dominusd())
  call = api.call
})
after(async () => {
  await w?.close()
})

const outcomes = async () => (await call('GET', `/v1/watched/outcomes?${new URLSearchParams({ pr: PR, session: 's-mon' })}`)).body.outcomes
const follow = (more = {}) => call('POST', '/v1/watched/follow', { prUrl: pullUrl(77), branch: 'jd/sync-retry', base: 'main', sha: HEAD, until: 'finishes', session: 's-mon', pane: '', tmux: '', ...more })
const withdraw = body => call('POST', '/v1/watched/withdraw', body)

test('a watcher asks to go on after the merge, hears the answer once, and the question then leaves', async () => {
  const asked = await follow()
  assert.equal(asked.status, 201)
  assert.deepEqual(await outcomes(), [])
  assert.equal((await call('POST', `/v1/proposals/${asked.body.id}/approve?wait=true`, {})).body.isOk, true)
  const [one, ...more] = await outcomes()
  assert.deepEqual([one.id, one.follows, more], [asked.body.id, true, []])
  assert.deepEqual((await outcomes()).map(o => o.id), [one.id], 'told again until the watcher says it told it')
  assert.deepEqual((await call('POST', '/v1/watched/outcomes/told', { id: one.id, seen: 'another' })).body, { isTold: false })
  assert.deepEqual((await call('POST', '/v1/watched/outcomes/told', { id: one.id, seen: one.seen })).body, { isTold: true })
  assert.deepEqual(await outcomes(), [])
  assert.equal((await call('GET', `/v1/proposals/${one.id}`)).body.status, 'done', 'its agent can’t look it up any more')
  assert.equal(await w.saved(`approvals/${one.id}.json`), undefined)
  assert.equal((await w.saved(`approvals-settled/${one.id}.json`)).status, 'done')
})

test('a question is withdrawn, and one that names no commit is refused', async () => {
  const { body } = await follow()
  assert.deepEqual((await withdraw({ what: 'question', proposalId: body.id })).body, { gone: [body.id] })
  assert.deepEqual((await withdraw({ what: 'question', proposalId: body.id })).body, { gone: [] })
  assert.equal((await follow({ sha: 'main' })).status, 422)
  assert.equal((await withdraw({ what: 'older', pr: PR })).status, 422)
  assert.equal((await call('POST', '/v1/watched/outcomes/told', { id: body.id })).status, 422)
  assert.equal((await call('POST', '/v1/watched/notes', { title: 'x' })).status, 422)
  assert.equal((await withdraw({ what: 'everything', pr: PR, head: null })).status, 422)
})

test('a note a watcher leaves shows with its link', async () => {
  const note = { id: noteId(4821), title: 'Pipeline failed', message: 'unit failed', url: pullUrl(77), isKept: true, session: 's-mon', pane: '', tmux: '', pid: process.pid }
  assert.equal((await call('POST', '/v1/watched/notes', note)).status, 204)
  const { notes } = (await api.get('/v1/snapshot')).body
  assert.equal(notes.find(n => n.title === note.title)?.url, note.url)
})

test('a note that is both left as a file and answered for is there once', async () => {
  const id = noteId(4821)
  const to = { session: 's-mon', pane: '', tmux: '', pid: process.pid }
  writeNote('Left twice', 'unit failed', to, { id }, join(w.env.XDG_STATE_HOME, 'dominus', 'notes'))
  assert.equal((await call('POST', '/v1/watched/notes', { id, title: 'Left twice', message: 'unit failed', ...to })).status, 204)
  assert.equal((await call('POST', '/v1/data/check')).status, 200)
  assert.equal((await api.get('/v1/snapshot')).body.notes.filter(n => n.title === 'Left twice').length, 1)
  assert.deepEqual((await api.get('/v1/data')).body.differences, [])
})

test('what was handed over about a PR reaches its watcher, and only that PR’s', async () => {
  const handoff = { at: 5, session: 's-work', isOpening: true, text: 'Read the spec first' }
  await w.save('agent-hub/monitors/handoffs.json', { [pullUrl(77)]: [handoff] })
  const about = async n => (await call('GET', `/v1/watched/handoffs?${new URLSearchParams({ url: pullUrl(n) })}`)).body.handoffs
  assert.deepEqual([await about(77), await about(78)], [[handoff], []])
})

test('a question being answered right now can’t be asked again', async () => {
  const { body } = await follow()
  await w.save(`dominus/approvals/${body.id}.json`, { ...(await w.saved(`approvals/${body.id}.json`)), running: { pid: process.pid } })
  assert.equal((await follow()).status, 409)
  assert.deepEqual((await withdraw({ what: 'everything', pr: PR })).body, { gone: [] })
})

test('the command itself tells its agent what was approved, through dominusd', async t => {
  const b = box('watched')
  b.routes(fixture('github_pr.json'))
  const forge = b.env()
  const done = { id: '2-reply-done', kind: 'reply', status: 'done', session: 's-watch', title: 'Reply to @alice', at: Date.now(), pr: { key: 'github.com/jd/gizmo#91' }, result: { message: 'Posted the reply' } }
  await w.save(`dominus/approvals/${done.id}.json`, done)
  const child = spawn(join(CONF, 'bin', 'dominus-watch-pr'), [GH_URL, '--session', 's-watch', '--interval', '60'], {
    env: { ...w.env, PATH: `${b.bin}:${w.env.PATH}`, FAKE_LOG: forge.FAKE_LOG, FAKE_ROUTES: forge.FAKE_ROUTES },
    cwd: b.clone(['origin', CLONE_URL]),
    stdio: ['ignore', 'pipe', 'ignore'],
    detached: true,
  })
  t.after(() => {
    if (child.pid && child.exitCode === null && child.signalCode === null) process.kill(-child.pid, 'SIGKILL')
    b.cleanup()
  })
  let line = ''
  // ast-grep-ignore: await-in-loop
  for await (const l of createInterface({ input: child.stdout })) if ((line = l).startsWith('[approval]')) break
  assert.equal(line, '[approval] reply 2-reply-done (Reply to @alice) approved: Posted the reply')
  // ast-grep-ignore: await-in-loop
  while ((await call('GET', `/v1/proposals/${done.id}`)).status !== 404) await sleep(50)
})
