// dominusd end to end: the real daemon, over its socket, in the fake world
// of world.mjs. Every route is called, each of its refusals is tried, and
// every response is checked against docs/api/openapi.yaml. The last tests
// fail when a route dominusd serves is missing from the spec, or the spec
// names one nobody called.

import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { CONF } from '../harness.mjs'
import { BOUND_ROUTES } from '../../backend/daemon/auth.ts'
import { request } from 'node:http'
import { check, operationOf, operations } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d
const called = new Set()

// Every call goes through here: checked against the spec, and counted.
async function call(method, path, body, headers) {
  const res = await d.call(method, path, body, headers)
  const o = operationOf(method, path)
  if (o) called.add(`${o.method} ${o.path}`)
  assert.deepEqual(check(method, path, res), [], `${method} ${path} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`)
  return res
}
const get = path => call('GET', path)
const post = (path, body = {}) => call('POST', path, body)
const patch = (path, body) => call('PATCH', path, body)
const put = (path, body) => call('PUT', path, body)
const del = path => call('DELETE', path)

const snapshot = async () => (await get('/v1/snapshot')).body
const agentOf = async id => (await snapshot()).agents.find(a => a.id === id)
async function until(what, fn, ms = 15000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`)
    await sleep(100)
  }
}

before(async () => {
  w = await world()
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

// ------------------------------------------------------------ state

test('health and the snapshot: every agent in its state, the proposals and the note', async () => {
  const h = (await get('/v1/health')).body
  assert.equal(h.version, '1')
  const s = await snapshot()
  const byId = Object.fromEntries(s.agents.map(a => [a.id, a]))
  assert.equal(byId['s-perm'].state, 'needs')
  assert.equal(byId['s-perm'].need, 'permission')
  assert.match(byId['s-perm'].cmd, /npm test -- checkout/)
  assert.equal(byId['s-work'].state, 'working')
  assert.equal(byId['s-done'].state, 'done')
  assert.equal(byId['s-stopped'].isStopped, true)
  assert.equal(byId['s-mon'].monitors.length, 1)
  assert.equal(byId['s-mon'].isWatcher, true)
  assert.deepEqual(s.proposals.map(p => p.id).sort(), ['1001-push-gad', '1002-reply-ci', '1003-retry', '1004-push-fail', '1006-comment-gad', '1007-comment-ci'])
  assert.equal(s.notes[0].title, 'Pipeline passed')
  assert.equal(s.counts.proposals, 6)
  // Handed back: shown apart, not counted.
  assert.deepEqual(s.handed.map(p => [p.id, p.status, p.agentId]), [['1005-jira-handed', 'handed', 's-mon']])
  assert.equal((await get('/v1/agents')).body.agents.length, s.agents.length)
})

test('events: a snapshot first, then each action result', async () => {
  const ev = d.events()
  try {
    const first = await ev.until(e => e.event === 'snapshot')
    assert.ok(Array.isArray(first.data.agents))
    const r = await post('/v1/prs/refresh')
    assert.equal(r.status, 202)
    const done = await ev.until(e => e.event === 'actionResult' && e.data.actionId === r.body.actionId, 30000)
    assert.equal(done.data.result.isOk, true)
  } finally {
    ev.stop()
  }
})

test('refusals: no such route, a method it lacks, a body that is not JSON', async () => {
  assert.equal((await d.get('/v1/nothing')).status, 404)
  assert.equal((await d.call('DELETE', '/v1/health')).status, 405)
  const bad = await d.call('POST', '/v1/agents', Buffer.from('{not json'), { 'content-type': 'application/json' })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.type, 'bad-json')
})

// ------------------------------------------------------------ agents

test('start an agent: claude --bg with New agent’s options, then it is on the board', async () => {
  const folder = join(w.root, 'projects', 'api')
  const r = await call('POST', '/v1/agents?wait=true', { folder, prompt: 'Add a health check', model: 'sonnet', permissionMode: 'plan', inWorktree: false })
  assert.equal(r.body.isOk, true, r.body.message)
  const bg = w.calls('claude-calls').find(c => c.args[0] === '--bg')
  assert.ok(bg, 'claude --bg was not run')
  assert.equal(bg.cwd, folder)
  assert.deepEqual(bg.args.slice(bg.args.indexOf('--model'), bg.args.indexOf('--model') + 2), ['--model', 'sonnet'])
  assert.ok(bg.args.includes('plan'))
  assert.match(bg.args.at(-1), /Add a health check/)
  // No --name, so Claude Code titles it; the job it printed finds it.
  assert.ok(!bg.args.includes('--name'), bg.args.join(' '))
  assert.match(r.body.jobId, /^job-started-/)
  const started = await until('the new agent', async () => (await snapshot()).agents.find(a => a.jobId === r.body.jobId))
  assert.equal(started.title, 'Add a health check', 'its prompt until Claude Code titles it, never the session file’s copy of it')
  assert.ok((await get('/v1/folders')).body.folders.some(f => f.path === folder))
  assert.ok((await get('/v1/folders?q=API')).body.folders.length >= 1)
})

test('start an agent: what it refuses', async () => {
  assert.equal((await post('/v1/agents', { folder: '/tmp' })).status, 422)
  const bad = await post('/v1/agents', { folder: '/tmp', prompt: 'x', model: 'gpt' })
  assert.equal(bad.status, 422)
  assert.equal(bad.body.errors[0].field, 'model')
  assert.equal((await post('/v1/agents', { folder: '/tmp', prompt: '   ' })).status, 422)
  // A folder that isn't there is refused, not started in.
  const nowhere = await post('/v1/agents', { folder: '/no/such/folder', prompt: 'x' })
  assert.equal(nowhere.status, 422)
  assert.equal(nowhere.body.errors[0].field, 'folder')
})

test('answer: a background agent has no prompt on screen to answer; one not asking is refused', async () => {
  const r = await post('/v1/agents/s-perm/answer', { decision: 'allow' })
  assert.equal(r.status, 200)
  assert.equal(r.body.isOk, false)
  assert.ok(r.body.message)
  assert.equal((await post('/v1/agents/s-work/answer', { decision: 'deny' })).status, 409)
  assert.equal((await post('/v1/agents/s-perm/answer', { decision: 'maybe' })).status, 422)
  assert.equal((await post('/v1/agents/nobody/answer', { decision: 'allow' })).status, 404)
  // A prompt other than the one the caller showed is left alone.
  const changed = await post('/v1/agents/s-perm/answer', { decision: 'allow', cmd: 'Bash(something else)' })
  assert.equal(changed.status, 409)
  assert.equal(changed.body.type, 'changed')
})

test('go and the desktop app: with neither there, each says so and raises nothing', async () => {
  const r = await post('/v1/agents/s-done/go')
  assert.equal(r.body.isOk, false)
  assert.ok(r.body.message)
  const desktop = (await post('/v1/desktop/open')).body
  assert.equal(typeof desktop.isOk, 'boolean')
  assert.ok(desktop.message)
})

test('terminal and transcript', async () => {
  const t = (await get('/v1/agents/s-perm/terminal')).body
  assert.match(t.argv[0], /bin\/dominus-attach$/)
  assert.deepEqual(t.argv.slice(1), ['job-perm'])
  // The Shell tab: the agent's own terminal, named for its job, in its folder.
  const sh = (await get('/v1/agents/s-perm/shell')).body
  assert.match(sh.argv[0], /bin\/dominus-term$/)
  assert.equal(sh.argv[1], 'job-perm')
  assert.equal(sh.argv[2], sh.cwd)
  assert.match(sh.argv[3], /^desk-shell-/)
  const page = (await get('/v1/agents/s-done/transcript')).body
  assert.equal(page.turns[0].role, 'assistant')
  assert.match(page.turns[0].text, /Fixed/)
  assert.ok(page.turns.some(x => x.role === 'tool' && x.text.startsWith('Edit(')))
  const one = (await get('/v1/agents/s-done/transcript?limit=1')).body
  assert.equal(one.turns.length, 1)
  assert.ok(one.nextCursor)
  const next = (await get(`/v1/agents/s-done/transcript?limit=1&cursor=${one.nextCursor}`)).body
  assert.notDeepEqual(next.turns[0], one.turns[0])
  assert.equal((await get('/v1/agents/nobody/transcript')).status, 404)
})

test('changes: the files an agent changed, one file’s diff, and what is refused', async () => {
  // s-done works in api, a repo with no commit yet: its new file is an
  // uncommitted change, and there's no branch to compare.
  const file = join(w.root, 'projects', 'api', 'login.js')
  writeFileSync(file, 'export const path = "/"\n')
  try {
    const c = (await get('/v1/agents/s-done/changes')).body
    assert.equal(c.base, 'work')
    assert.equal(c.main, null)
    assert.deepEqual(
      c.files.map(f => [f.path, f.status, f.add]),
      [['login.js', 'A', 1]],
    )
    assert.deepEqual(c.counts, { work: 1, branch: null })
    const d = (await get('/v1/agents/s-done/changes/diff?path=login.js&space=true&full=true')).body
    assert.match(d.diff, /^\+export const path = "\/"$/m)
    // A path the base doesn't list reads nothing, wherever it points.
    assert.equal((await get('/v1/agents/s-done/changes/diff?path=../web/x')).body.diff, '')
    assert.equal((await get('/v1/agents/s-done/changes?base=branch')).status, 422)
    assert.equal((await get('/v1/agents/s-done/changes?base=--output=/tmp/x')).status, 422)
    assert.equal((await get('/v1/agents/s-done/changes/diff')).status, 422)
    assert.equal((await get('/v1/agents/nobody/changes')).status, 404)

    // Viewed as the file is now: kept by dominusd, lost once it changes.
    assert.equal(c.files[0].viewed, false)
    assert.deepEqual((await put('/v1/agents/s-done/changes/viewed', { path: 'login.js' })).body, { path: 'login.js', viewed: true })
    assert.equal((await get('/v1/agents/s-done/changes')).body.files[0].viewed, true)
    writeFileSync(file, 'export const path = "/login"\n')
    assert.equal((await get('/v1/agents/s-done/changes')).body.files[0].viewed, false)
    await put('/v1/agents/s-done/changes/viewed', { path: 'login.js', base: 'work' })
    assert.deepEqual((await put('/v1/agents/s-done/changes/viewed', { path: 'login.js', viewed: false })).body, { path: 'login.js', viewed: false })
    assert.equal((await get('/v1/agents/s-done/changes')).body.files[0].viewed, false)
    // Only a file the agent changed.
    assert.equal((await put('/v1/agents/s-done/changes/viewed', { path: '../web/x' })).status, 422)
    assert.equal((await put('/v1/agents/s-done/changes/viewed', {})).status, 422)
    assert.equal((await put('/v1/agents/s-done/changes/viewed', { path: 'login.js', base: '--output=/tmp/x' })).status, 422)
    // Several at once (All viewed): all of them or none.
    assert.equal((await put('/v1/agents/s-done/changes/viewed', { paths: ['login.js', '../web/x'] })).status, 422)
    assert.equal((await get('/v1/agents/s-done/changes')).body.files[0].viewed, false)
    assert.deepEqual((await put('/v1/agents/s-done/changes/viewed', { paths: ['login.js'] })).body, { paths: ['login.js'], viewed: true })
    assert.equal((await get('/v1/agents/s-done/changes')).body.files[0].viewed, true)
    assert.deepEqual((await put('/v1/agents/s-done/changes/viewed', { paths: ['login.js'], viewed: false })).body, { paths: ['login.js'], viewed: false })
    assert.equal((await get('/v1/agents/s-done/changes')).body.files[0].viewed, false)
    assert.equal((await put('/v1/agents/s-done/changes/viewed', { paths: [] })).status, 422)
    assert.equal((await put('/v1/agents/s-done/changes/viewed', { path: 'login.js', paths: ['login.js'] })).status, 422)
  } finally {
    rmSync(file)
  }
})

test('diagrams: listed and served as the image the pane drew', async () => {
  const list = (await get('/v1/agents/s-done/diagrams')).body.diagrams
  assert.deepEqual(list.map(x => x.title), ['Login flow'])
  // Its id is its picture's name, kept while other diagrams close.
  assert.ok(list[0].id && list[0].id !== '0')
  const img = await get(`/v1/agents/s-done/diagrams/${encodeURIComponent(list[0].id)}/image`)
  assert.equal(img.type, 'image/png')
  assert.equal(img.raw.subarray(1, 4).toString(), 'PNG')
  assert.equal((await get('/v1/agents/s-done/diagrams/9/image')).status, 404)
  assert.deepEqual((await get('/v1/agents/s-work/diagrams')).body.diagrams, [])
  // A pane file an agent wrote can name any file; only the mod's own
  // pictures are served.
  const panes = join(w.box.env.XDG_CACHE_HOME, 'claude-diagram-pane', 'panes')
  const elsewhere = join(w.box.home, 'secret.png')
  writeFileSync(elsewhere, readFileSync(join(panes, '..', 'login.png')))
  const was = readFileSync(join(panes, 'job-job-done.json'), 'utf8')
  writeFileSync(join(panes, 'job-job-done.json'), JSON.stringify({ diagrams: [{ title: 'Sly', file: elsewhere, width: 1, height: 1 }] }))
  try {
    assert.equal((await get('/v1/agents/s-done/diagrams/secret/image')).status, 404)
  } finally {
    writeFileSync(join(panes, 'job-job-done.json'), was)
  }
  // Closed: gone from the list, its picture kept.
  assert.equal((await del(`/v1/agents/s-done/diagrams/${encodeURIComponent(list[0].id)}`)).status, 204)
  assert.deepEqual((await get('/v1/agents/s-done/diagrams')).body.diagrams, [])
  assert.ok(existsSync(join(panes, '..', 'login.png')))
  assert.equal((await del(`/v1/agents/s-done/diagrams/${encodeURIComponent(list[0].id)}`)).status, 404)
})

test('the snapshot versions each resource a client fetches, and a change moves its version', async () => {
  const revs = async () => (await get('/v1/snapshot')).body.revs
  const was = await revs()
  for (const path of ['/v1/todos', '/v1/settings', '/v1/prs', '/v1/pipelines', '/v1/monitors', '/v1/tickets', '/v1/proposals', '/v1/agents/*/diagrams']) assert.ok(was[path], `no version for ${path}`)
  // Pipelines' version moves each minute (a finished one ages out), so it's left out here.
  const still = ({ '/v1/pipelines': _, ...rest }) => rest
  assert.deepEqual(still(await revs()), still(was), 'nothing changed, nothing moves')
  const added = await post('/v1/todos', { title: 'Version me', category: 'docs', folder: join(w.root, 'projects', 'web') })
  const now = await revs()
  assert.notEqual(now['/v1/todos'], was['/v1/todos'])
  assert.equal(now['/v1/settings'], was['/v1/settings'])
  await del(`/v1/todos/${added.body.id}`)
})

test('seen moves a finished agent from Done to Idle', async () => {
  assert.equal((await post('/v1/agents/s-done/seen')).status, 204)
  await until('s-done idle', async () => (await agentOf('s-done'))?.state === 'idle')
})

test('restart: a stopped agent is respawned, a live one refused; restart-stopped finds none left', async () => {
  assert.equal((await post('/v1/agents/s-work/restart')).status, 409)
  // Only those the question named, of those still stopped.
  const named = await call('POST', '/v1/agents/restart-stopped?wait=true', { agentIds: ['s-gone'] })
  assert.equal(named.body.isOk, true, named.body.message)
  assert.ok(!w.calls('claude-calls').some(c => c.args[0] === 'respawn'), 'an agent nobody named was respawned')
  const r = await call('POST', '/v1/agents/s-stopped/restart?wait=true')
  assert.equal(r.status, 200)
  assert.ok(w.calls('claude-calls').some(c => c.args[0] === 'respawn' && c.args[1] === 'job-stopped'), 'claude respawn was not run')
  await until('s-stopped live', async () => (await agentOf('s-stopped'))?.isStopped === false)
  const all = await post('/v1/agents/restart-stopped')
  assert.equal(all.status, 200)
  assert.equal(all.body.isOk, false)
})

test('close: refused while it works; an idle background agent is ended', async () => {
  const busy = await post('/v1/agents/s-work/close')
  assert.equal(busy.status, 409)
  assert.ok(busy.body.title)
  // The question said its tab would close; it would now end a job instead.
  const other = await post('/v1/agents/s-done/close', { place: 'tab 2', how: 'tab' })
  assert.equal(other.status, 409)
  assert.equal(other.body.type, 'changed')
  const r = await post('/v1/agents/s-done/close', { place: 'tab 2', how: 'job' })
  assert.equal(r.status, 200)
  assert.ok(r.body.message)
})

// ------------------------------------------------------------ proposals

test('proposals: a Jira comment’s screenshots, only dominusd’s own copies of them', async () => {
  const p = (await get('/v1/proposals/1005-jira-handed')).body
  assert.equal(p.images.length, 2)
  for (const n of [0, 1]) {
    const img = await get(`/v1/proposals/1005-jira-handed/images/${n}`)
    assert.equal(img.type, 'image/png')
    assert.deepEqual(img.raw, readFileSync(p.images[n]))
  }
  for (const n of ['2', '-1', '1.0', 'x']) assert.equal((await get(`/v1/proposals/1005-jira-handed/images/${n}`)).status, 404, n)
  assert.equal((await get('/v1/proposals/1001-push-gad/images/0')).status, 404)
  assert.equal((await get('/v1/proposals/nope/images/0')).status, 404)
  // The agent writes the proposal's file: a path in it outside the copies,
  // a link out of them, or a copy that isn't a picture is never served.
  const approvals = join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'approvals')
  const file = join(approvals, '1005-jira-handed.json')
  const kept = readFileSync(file, 'utf8')
  const secret = join(w.box.home, 'secret.png')
  writeFileSync(secret, readFileSync(p.images[0]))
  const link = join(p.images[0], '..', '..', '..', 'link.png')
  symlinkSync(secret, link)
  const text = join(p.images[0], '..', 'notes.png')
  writeFileSync(text, 'not a picture')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(kept), images: [secret, link, text] }))
  try {
    for (const n of [0, 1, 2]) assert.equal((await get(`/v1/proposals/1005-jira-handed/images/${n}`)).status, 404, String(n))
  } finally {
    writeFileSync(file, kept)
    rmSync(link)
    rmSync(text)
  }
})

test('proposals: listed, read whole, and a push’s diff whole or by commit', async () => {
  const list = (await get('/v1/proposals')).body.proposals
  assert.equal(list.length, 6)
  // A comment says where its line is in the MR's diff on the web.
  const sha1 = createHash('sha1').update('.gitlab-ci.yml').digest('hex')
  assert.equal((await get('/v1/proposals/1007-comment-ci')).body.comment.url, `https://gitlab.example.com/jl/ci-playground/-/merge_requests/128/diffs#${sha1}_10_12`)
  const comment = (await get('/v1/proposals/1006-comment-gad')).body
  assert.deepEqual([comment.context, comment.comment.sha], ['The caller at lib/run.js:10-12 already retries. See https://example.com/retries.', 'abc1234'])
  assert.equal((await get('/v1/proposals/1001-push-gad')).body.context, null)
  const push = (await get('/v1/proposals/1001-push-gad')).body
  assert.equal(push.push.commits.length, 2)
  assert.equal(push.agentId, 's-mon')
  const whole = (await get('/v1/proposals/1001-push-gad/diff')).body
  assert.deepEqual(whole.files.map(f => f.path).sort(), ['log.js', 'sync.js'])
  assert.match(whole.diff, /\+export const log/)
  const one = (await get(`/v1/proposals/1001-push-gad/diff?commit=${w.shas.first}`)).body
  // Only a commit's id: nothing git would read as an option.
  assert.equal((await get('/v1/proposals/1001-push-gad/diff?commit=--output=/tmp/x')).status, 422)
  assert.deepEqual(one.files.map(f => f.path), ['sync.js'])
  const file = (await get('/v1/proposals/1001-push-gad/diff?path=log.js')).body
  assert.deepEqual(file.files.map(f => f.path).sort(), ['log.js', 'sync.js'], 'the file list stays whole')
  assert.match(file.diff, /\+export const log/)
  assert.doesNotMatch(file.diff, /sync\.js/)
  assert.equal((await get('/v1/proposals/1001-push-gad/diff?path=nope.js')).body.diff, '')
  // The whole file as context, which its code is coloured from.
  assert.match((await get('/v1/proposals/1001-push-gad/diff?path=sync.js&full=true')).body.diff, /^@@ -1,3 \+1,7 @@$/m)
  assert.equal((await get('/v1/proposals/1002-reply-ci/diff')).status, 422)

  // Viewed as the file is at the push's head, kept with the proposing
  // agent's Changes marks: lost once the worktree changes it.
  assert.deepEqual(whole.files.map(f => f.viewed), [false, false])
  assert.deepEqual((await put('/v1/proposals/1001-push-gad/viewed', { path: 'log.js' })).body, { path: 'log.js', viewed: true })
  const viewedNow = async () => (await get('/v1/proposals/1001-push-gad/diff')).body.files.filter(f => f.viewed).map(f => f.path)
  assert.deepEqual(await viewedNow(), ['log.js'])
  const log = join(w.root, 'projects', 'gad', 'log.js')
  const kept = readFileSync(log, 'utf8')
  writeFileSync(log, 'changed since\n')
  try {
    assert.deepEqual(await viewedNow(), [])
    assert.equal((await put('/v1/proposals/1001-push-gad/viewed', { path: 'log.js' })).status, 409)
  } finally {
    writeFileSync(log, kept)
  }
  assert.deepEqual(await viewedNow(), ['log.js'])
  assert.deepEqual((await put('/v1/proposals/1001-push-gad/viewed', { path: 'log.js', viewed: false })).body, { path: 'log.js', viewed: false })
  assert.deepEqual(await viewedNow(), [])
  // Several at once (All viewed): all of them or none.
  assert.deepEqual((await put('/v1/proposals/1001-push-gad/viewed', { paths: ['log.js', 'sync.js'] })).body, { paths: ['log.js', 'sync.js'], viewed: true })
  assert.deepEqual((await viewedNow()).sort(), ['log.js', 'sync.js'])
  assert.deepEqual((await put('/v1/proposals/1001-push-gad/viewed', { paths: ['log.js', 'sync.js'], viewed: false })).body, { paths: ['log.js', 'sync.js'], viewed: false })
  writeFileSync(log, 'changed since\n')
  try {
    assert.equal((await put('/v1/proposals/1001-push-gad/viewed', { paths: ['sync.js', 'log.js'] })).status, 409)
  } finally {
    writeFileSync(log, kept)
  }
  assert.deepEqual(await viewedNow(), [])
  assert.equal((await put('/v1/proposals/1001-push-gad/viewed', { paths: ['sync.js', '../api/x'] })).status, 422)
  assert.deepEqual(await viewedNow(), [])
  // Only a file the push changes, of a push.
  assert.equal((await put('/v1/proposals/1001-push-gad/viewed', { path: '../api/x' })).status, 422)
  assert.equal((await put('/v1/proposals/1001-push-gad/viewed', {})).status, 422)
  assert.equal((await put('/v1/proposals/1002-reply-ci/viewed', { path: 'x' })).status, 422)
  assert.equal((await put('/v1/proposals/nope/viewed', { path: 'x' })).status, 404)
  assert.equal((await get('/v1/proposals/nope')).status, 404)
  assert.equal((await get('/v1/proposals/nope/diff')).status, 404)
})

test('approve with an edited reply: dominusd posts the new text to its thread, and it leaves the list', async () => {
  const r = await call('POST', '/v1/proposals/1002-reply-ci/approve?wait=true', { body: 'Cached per branch now.' })
  assert.equal(r.body.isOk, true, r.body.message)
  assert.equal(r.body.message, 'Posted the reply to @amy')
  const posted = w.calls('forge-calls').find(c => c.includes('POST') && c.some(a => /discussions\/d-12\/notes$/.test(a)))
  assert.ok(posted, 'the reply was not posted to the thread')
  assert.ok(posted.includes('body=Cached per branch now.'))
  assert.ok(!(await get('/v1/proposals')).body.proposals.some(p => p.id === '1002-reply-ci'))
  assert.equal((await get('/v1/proposals/1002-reply-ci')).body.status, 'done')
  const again = await post('/v1/proposals/1002-reply-ci/approve')
  assert.equal(again.status, 409)
  assert.equal(again.body.type, 'already-settled')
})

test('approve a push without a commit, and always: the commit is dropped and the setting saved', async () => {
  const before = (await get('/v1/proposals/1001-push-gad')).body.alwaysSetting
  assert.ok(before)
  const r = await call('POST', '/v1/proposals/1001-push-gad/approve?wait=true', { drop: [w.shas.head], always: true })
  assert.equal(r.body.isOk, true, r.body.message)
  // Handed back: the session drops it, checks, and proposes again.
  const handed = (await get('/v1/proposals/1001-push-gad')).body
  assert.equal(handed.status, 'handed')
  assert.ok(!w.calls('forge-calls').some(c => c.includes('push')), 'nothing was pushed')
  const settings = JSON.parse(readFileSync(w.env.AGENT_HUB_SETTINGS, 'utf8'))
  assert.ok(before in settings, `${before} not saved`)
})

test('a hand-back: listed apart, whole among the records, never approved, and dismissable', async () => {
  const list = (await get('/v1/proposals')).body
  assert.ok(!list.proposals.some(p => p.id === '1005-jira-handed'))
  assert.deepEqual(list.handed.map(p => p.id).sort(), ['1001-push-gad', '1005-jira-handed'])
  const records = (await get('/v1/proposal-records')).body.proposals
  const rec = records.find(p => p.id === '1005-jira-handed')
  assert.equal(rec.body, 'Tested: it works.')
  assert.equal(rec.isRunning, false)
  assert.ok(records.some(p => p.id === '1003-retry' && p.job?.name === 'test:unit'), 'a pending one whole too')
  assert.equal((await get('/v1/proposals/1005-jira-handed')).body.status, 'handed')
  const again = await post('/v1/proposals/1005-jira-handed/approve')
  assert.equal(again.status, 409)
  assert.equal(again.body.type, 'already-settled')
  assert.equal((await post('/v1/proposals/1005-jira-handed/reject')).status, 409)
  assert.equal((await del('/v1/proposals/1005-jira-handed')).status, 204)
  assert.ok(!(await snapshot()).handed.some(p => p.id === '1005-jira-handed'))
})

test('reject turns one down; a failing approval says why; dismiss clears it', async () => {
  const r = await post('/v1/proposals/1003-retry/reject')
  assert.equal(r.body.isOk, true, r.body.message)
  assert.equal((await get('/v1/proposals/1003-retry')).body.status, 'rejected')
  // Its remote is gone from the file: git refuses, and nothing is pushed.
  const fail = await call('POST', '/v1/proposals/1004-push-fail/approve?wait=true')
  assert.equal(fail.body.isOk, false)
  assert.ok(fail.body.message)
  assert.equal((await get('/v1/proposals/1004-push-fail')).body.status, 'failed')
  assert.equal((await del('/v1/proposals/1004-push-fail')).status, 204)
  assert.equal((await del('/v1/proposals/1004-push-fail')).status, 404)
  assert.equal((await post('/v1/proposals/nope/reject')).status, 404)
})

// ------------------------------------------------------------ forge and monitors

test('PRs and MRs from every host, and babysitting one', async () => {
  const prs = (await get('/v1/prs?refresh=true')).body
  assert.deepEqual(prs.hosts.map(h => [h.host, h.isOk]), [
    ['github.com', true],
    ['gitlab.example.com', true],
  ])
  const pr = prs.prs.find(p => p.url === 'https://github.com/jl/dotfiles/pull/44')
  assert.ok(pr)
  assert.equal(pr.monitorKey, null)
  const r = await call('POST', '/v1/monitors/pr?wait=true', { prUrls: [pr.url], until: '24h', watch: { rebase: false } })
  assert.equal(r.body.isOk, true, r.body.message)
  const bg = w.calls('claude-calls').findLast(c => c.args[0] === '--bg')
  assert.match(bg.args.at(-1), /pr-babysit/)
  assert.match(bg.args.at(-1), /dotfiles\/pull\/44/)
  assert.equal((await post('/v1/monitors/pr', { prUrls: [] })).status, 422)
  assert.equal((await post('/v1/monitors/pr', { prUrls: ['https://github.com/x/y/pull/1'] })).status, 404)
  assert.equal((await post('/v1/monitors/pr', { prUrls: [pr.url], until: 'forever' })).status, 422)
})

test('pipelines, their gates, and watching one', async () => {
  const p = (await get('/v1/pipelines?refresh=true')).body
  assert.ok(p.pipelines.length > 0)
  const gated = p.pipelines.find(x => x.gates.length)
  assert.ok(gated, 'no pipeline with a gate')
  const g = gated.gates[0]
  const r = await call('POST', `/v1/pipelines/${encodeURIComponent(gated.key)}/gates/${encodeURIComponent(g.key)}/run?wait=true`)
  assert.equal(r.status, 200)
  assert.ok(r.body.message)
  assert.equal((await post(`/v1/pipelines/${encodeURIComponent(gated.key)}/gates/nope/run`)).status, 404)
  assert.equal((await post('/v1/pipelines/nope/gates/nope/run')).status, 404)
  const pk = encodeURIComponent(gated.key)
  assert.equal((await post(`/v1/pipelines/${pk}/gates/${encodeURIComponent(g.key)}/skip`)).status, 204)
  const skipped = (await get('/v1/pipelines')).body.pipelines.find(x => x.key === gated.key)
  assert.equal(skipped.gates.find(x => x.key === g.key).isSkipped, true)
  assert.equal((await post(`/v1/pipelines/${pk}/gates/nope/skip`)).status, 404)
  assert.equal((await post(`/v1/pipelines/${pk}/dismiss`)).status, 204)
  let list = (await get('/v1/pipelines')).body
  assert.deepEqual([list.pipelines.some(x => x.key === gated.key), list.dismissed.includes(gated.key)], [false, true])
  assert.equal((await del(`/v1/pipelines/${pk}/dismiss`)).status, 204)
  list = (await get('/v1/pipelines')).body
  assert.deepEqual([list.pipelines.some(x => x.key === gated.key), list.dismissed], [true, []])
  assert.equal((await post('/v1/pipelines/nope/dismiss')).status, 404)
  const watch = await call('POST', '/v1/monitors/pipeline?wait=true', { target: 'github.com/jl/dotfiles@main' })
  assert.equal(watch.body.isOk, true, watch.body.message)
  assert.match(w.calls('claude-calls').findLast(c => c.args[0] === '--bg').args.at(-1), /pipeline-watch/)
  assert.equal((await post('/v1/monitors/pipeline', {})).status, 422)
  // Only a target the watcher can read starts an agent: a typo, a PR link,
  // or one with a line break in it is refused, as Monitors' own field is.
  for (const target of ['main', 'https://github.com/jl/dotfiles/pull/3', 'github.com/jl/dotfiles@main\nrm -rf ~']) {
    assert.equal((await post('/v1/monitors/pipeline', { target })).status, 422, target)
  }
})

test('logs: where they can be read from, and starting a watcher', async () => {
  const folder = join(w.root, 'projects', 'api')
  const s = (await get(`/v1/logs/sources?folder=${encodeURIComponent(folder)}`)).body
  assert.deepEqual(s.sources.map(x => x.id), ['docker', 'kubernetes', 'elastic'])
  assert.deepEqual(s.protectedEnvs, ['us'])
  const r = await call('POST', '/v1/monitors/logs?wait=true', { env: 'local', source: 'docker', folder, watchFor: 'timeouts' })
  assert.equal(r.status, 200)
  assert.ok(r.body.message)
  assert.equal((await post('/v1/monitors/logs', { env: 'local', source: 'syslog', folder })).status, 422)
  // A folder that isn't there is named as such, not as claude failing to start.
  const gone = await post('/v1/monitors/logs', { env: 'local', source: 'docker', folder: join(w.root, 'no-such-folder'), watchFor: 'x' })
  assert.equal(gone.status, 422)
  assert.match(gone.body.title, /No folder .*no-such-folder/)
})

test('monitors: the running one listed, then stopped', async () => {
  const m = (await get('/v1/monitors')).body.monitors.find(x => x.key === 's-mon:t1')
  assert.ok(m)
  assert.equal(m.agentId, 's-mon')
  const r = await post(`/v1/monitors/${encodeURIComponent(m.key)}/stop`)
  assert.equal(r.status, 200)
  assert.ok(r.body.message)
  assert.equal((await post('/v1/monitors/nope/stop')).status, 404)
})

// ------------------------------------------------------------ tickets

test('tickets: the board from Jira, a board search, and starting a worker', async () => {
  const r = await call('POST', '/v1/tickets/refresh?wait=true')
  assert.equal(r.body.isOk, true, r.body.message)
  const t = (await get('/v1/tickets')).body
  assert.equal(t.board.name, 'Payments')
  assert.deepEqual(t.tickets.map(x => x.key).sort(), ['ENG-1', 'ENG-2', 'ENG-3', 'ENG-4'])
  assert.deepEqual(t.tickets.find(x => x.key === 'ENG-2').lane, 'mine')
  const boards = (await get('/v1/tickets/boards?q=Pay')).body.boards
  assert.equal(boards[0].name, 'Payments')
  const pick = await call('PUT', '/v1/tickets/board?wait=true', { boardId: '42' })
  assert.equal(pick.status, 200)
  // A board just picked is fetched again before its tickets are there.
  await call('POST', '/v1/tickets/refresh?wait=true')
  const start = await call('POST', '/v1/tickets/ENG-1/agents?wait=true', { role: 'work' })
  assert.equal(start.body.isOk, true, JSON.stringify(start.body))
  assert.match(w.calls('claude-calls').findLast(c => c.args[0] === '--bg').args.at(-1), /ticket-work .*ENG-1/)
  assert.match((await get('/v1/tickets')).body.links['ENG-1'].work.name, /^ENG-1-/)
  const timed = await call('POST', '/v1/tickets/refresh?wait=true&fresh=false')
  assert.equal(timed.body.isOk, true, timed.body.message)
  assert.equal((await post('/v1/tickets/ENG-1/agents', { role: 'boss' })).status, 422)
  assert.equal((await post('/v1/tickets/ENG-1/agents', { role: 'work', isFix: true })).status, 422)
  assert.equal((await post('/v1/tickets/ENG-99/agents', { role: 'work' })).status, 404)
  assert.equal((await put('/v1/tickets/board', {})).status, 422)
})

test('tickets: a card dragged to another column moves in Jira, and a refused move says why', async () => {
  await call('POST', '/v1/tickets/refresh?wait=true')
  const moved = await call('POST', '/v1/tickets/ENG-4/move?wait=true', { columnId: '1' })
  assert.equal(moved.status, 200)
  assert.equal(moved.body.isOk, true, moved.body.message)
  assert.equal((await get('/v1/tickets')).body.tickets.find(x => x.key === 'ENG-4').isMoving, false)
  const refused = await call('POST', '/v1/tickets/ENG-4/move?wait=true', { columnId: '3' })
  assert.equal(refused.body.isOk, false)
  assert.match(refused.body.message, /ENG-4 can't go to Done/)
  assert.equal((await post('/v1/tickets/ENG-4/move', { columnId: '9' })).status, 422)
  assert.equal((await post('/v1/tickets/ENG-4/move', {})).status, 422)
  assert.equal((await post('/v1/tickets/ENG-99/move', { columnId: '1' })).status, 404)
})

// ------------------------------------------------------------ todos

test('todos: list, add, change, finish, delete', async () => {
  const list = (await get('/v1/todos')).body
  assert.equal(list.todos.length, 3)
  assert.equal((await get('/v1/todos?done=false')).body.todos.length, 2)
  const added = await post('/v1/todos', { title: 'Check the API docs', category: 'docs', folder: join(w.root, 'projects', 'web') })
  assert.equal(added.status, 201)
  const id = added.body.id
  const changed = await patch(`/v1/todos/${id}`, { note: 'the yaml', type: 'review', isDone: true })
  assert.equal(changed.body.note, 'the yaml')
  assert.ok(changed.body.doneAt)
  assert.equal((await patch(`/v1/todos/${id}`, { isDone: false })).body.doneAt, null)
  // An edit that sends every field back, a type of none as null.
  const cleared = await patch(`/v1/todos/${id}`, { title: 'Check the API docs', category: 'docs', type: null, note: 'the yaml' })
  assert.equal(cleared.status, 200)
  assert.equal(cleared.body.type, null)
  assert.equal((await patch(`/v1/todos/${id}`, { category: 'nope' })).status, 422)
  assert.equal((await patch(`/v1/todos/${id}`, { title: '' })).status, 422)
  assert.equal((await post('/v1/todos', { note: 'no title' })).status, 422)
  assert.equal((await del(`/v1/todos/${id}`)).status, 204)
  assert.equal((await del(`/v1/todos/${id}`)).status, 404)
  assert.equal((await patch('/v1/todos/zzz', { note: 'x' })).status, 404)
})

test('an Idempotency-Key sent again gets the first reply, not a second todo; with another body it is refused', async () => {
  const folder = join(w.root, 'projects', 'web')
  const key = { 'idempotency-key': 'e2e-once-1' }
  const first = await call('POST', '/v1/todos', { title: 'Only once', folder }, key)
  assert.equal(first.status, 201)
  const again = await call('POST', '/v1/todos', { title: 'Only once', folder }, key)
  assert.equal(again.status, 201)
  assert.equal(again.body.id, first.body.id)
  assert.equal((await get('/v1/todos')).body.todos.filter(t => t.title === 'Only once').length, 1)
  const other = await call('POST', '/v1/todos', { title: 'Something else', folder }, key)
  assert.equal(other.status, 422)
  assert.equal(other.body.type, 'idempotency-mismatch')
  assert.equal((await del(`/v1/todos/${first.body.id}`)).status, 204)
})

test('todos: hand one to an agent, file a message, retry', async () => {
  const folder = join(w.root, 'projects', 'api')
  const r = await call('POST', '/v1/todos/handoff?wait=true', { todoIds: ['a1'], folder, inWorktree: false })
  assert.equal(r.status, 200)
  assert.match(w.calls('claude-calls').findLast(c => c.args[0] === '--bg').args.at(-1), /release notes/)
  assert.equal((await post('/v1/todos/handoff', { todoIds: [], folder })).status, 422)
  assert.equal((await post('/v1/todos/handoff', { todoIds: ['zzz'], folder })).status, 404)
  const filed = await post('/v1/todos/file', { text: 'remember to rotate the keys', folder })
  assert.equal(filed.status, 200)
  assert.equal((await post('/v1/todos/file', { folder })).status, 422)
  assert.equal((await post('/v1/todos/b2/retry')).status, 200)
  assert.equal((await post('/v1/todos/zzz/retry')).status, 404)
})

test('todos: replace a failed filing, drop one only while it files, move one, record its tab', async () => {
  const file = w.box.env.TODO_FILE
  const store = JSON.parse(readFileSync(file, 'utf8'))
  const now = Date.now()
  store.items.push(
    { id: 'f5', title: 'Rotate the keys', cat: 'bug', note: '', by: 'claude', created: now - 60_000, done: null, root: '', repo: '', filing: { started: now - 60_000, error: 'claude exited' } },
    { id: 'f6', title: 'Check the dashboard', cat: 'bug', note: '', by: 'claude', created: now - 1000, done: null, root: '', repo: '', filing: { started: now - 1000 } },
  )
  writeFileSync(file, JSON.stringify(store))
  const shown = (await get('/v1/todos')).body.todos
  const f5 = shown.find(t => t.id === 'f5')
  assert.deepEqual([f5.filing, f5.filingError, f5.filingStartedAt], ['failed', 'claude exited', now - 60_000])
  assert.equal(shown.find(t => t.id === 'f6').filing, 'filing')

  const replaced = await post('/v1/todos', { title: 'Rotate the API keys', category: 'bug', replaces: 'f5', images: [] })
  assert.equal(replaced.status, 201)
  assert.deepEqual([replaced.body.id, replaced.body.title, replaced.body.filing], ['f5', 'Rotate the API keys', null])

  // A drop asked while it was filing: one filed meanwhile stays.
  const filed = await del('/v1/todos/f5?ifFiling=true')
  assert.deepEqual([filed.status, filed.body.type], [409, 'filed'])
  assert.equal((await del('/v1/todos/f6?ifFiling=true')).status, 204)

  const web = join(w.root, 'projects', 'web')
  const moved = await patch('/v1/todos/f5', { repo: 'web', root: web })
  assert.deepEqual([moved.body.repo, moved.body.root, moved.body.origin.cwd], ['web', web, web])
  assert.equal((await patch('/v1/todos/f5', { repo: 'web' })).status, 422, 'a repo needs its root')
  // The repos a todo can move to: those todos are in and their siblings.
  const repos = (await get('/v1/todos/repos')).body.repos
  assert.ok(repos.some(r => r.repo === 'web' && r.root === web), 'web is a repo a todo can move to')
  assert.ok(repos.some(r => r.repo === 'api'))
  const tab = await patch('/v1/todos/f5', { pane: '%7', paneServer: '1700000500' })
  assert.deepEqual([tab.body.origin.pane, tab.body.origin.paneServer], ['%7', '1700000500'])
  assert.equal((await del('/v1/todos/f5')).status, 204)
})

// ------------------------------------------------------------ settings

test('settings: read, change, refuse, reset', async () => {
  const s = (await get('/v1/settings')).body
  const row = s.sections.flatMap(x => x.rows).find(r => r.key === 'newAgent.task.model')
  assert.ok(row)
  const changed = (await patch('/v1/settings', { 'newAgent.task.model': 'sonnet' })).body
  assert.equal(changed.sections.flatMap(x => x.rows).find(r => r.key === 'newAgent.task.model').value, 'sonnet')
  const bad = await patch('/v1/settings', { 'newAgent.task.model': 'sonnet', 'todo.keepDone': 'lots' })
  assert.equal(bad.status, 422)
  assert.equal(bad.body.errors[0].field, 'todo.keepDone')
  assert.equal((await patch('/v1/settings', { 'no.such': 1 })).status, 422)
  assert.equal((await patch('/v1/settings', {})).status, 422)
  // A change that's refused saves nothing: the model stays as it was.
  const now = (await get('/v1/settings')).body.sections.flatMap(x => x.rows)
  assert.equal(now.find(r => r.key === 'newAgent.task.model').value, 'sonnet')
  const reset = (await del('/v1/settings/newAgent.task.model')).body
  assert.equal(reset.sections.flatMap(x => x.rows).find(r => r.key === 'newAgent.task.model').value, row.default)
  assert.equal((await del('/v1/settings/no.such')).status, 404)
  // Reset to defaults: every setting at once.
  await patch('/v1/settings', { 'newAgent.task.model': 'haiku', 'todo.keepDone': 3 })
  const all = (await del('/v1/settings')).body.sections.flatMap(x => x.rows).filter(r => r.key)
  assert.deepEqual(
    all.filter(r => JSON.stringify(r.value) !== JSON.stringify(r.default)).map(r => r.key),
    [],
  )
})

test('prompts', async () => {
  const prompts = (await get('/v1/prompts')).body.prompts
  assert.deepEqual(prompts.map(p => p.id), ['task', 'todo-handoff', 'ticket', 'review', 'test'])
  const saved = (await put('/v1/prompts/review', { body: 'Be brief.\n' })).body
  assert.equal(readFileSync(saved.path, 'utf8'), 'Be brief.\n')
  assert.equal((await get('/v1/prompts')).body.prompts.find(p => p.id === 'review').body, 'Be brief.\n')
  assert.equal((await put('/v1/prompts/nope', { body: 'x' })).status, 404)
  assert.equal((await put('/v1/prompts/task', {})).status, 422)
})

// ------------------------------------------------------------ media and tray

test('images: saved where prompts name them; anything else refused', async () => {
  const png = readFileSync(join(w.box.env.XDG_CACHE_HOME, 'claude-diagram-pane', 'login.png'))
  const r = await call('POST', '/v1/images', png, { 'content-type': 'image/png' })
  assert.equal(r.status, 201)
  assert.ok(existsSync(r.body.path))
  assert.equal((await call('POST', '/v1/images', Buffer.from('hi'), { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await call('POST', '/v1/images', Buffer.alloc(0), { 'content-type': 'image/png' })).status, 422)
})

test('tray: its rows, seen, a button, and dismissing a note', async () => {
  const tray = (await get('/v1/tray')).body
  assert.ok(tray.items.length > 0)
  const seen = (await post('/v1/tray/seen', {})).body
  assert.ok(seen.count >= 0)
  const note = tray.items.find(i => i.id.startsWith('n:'))
  assert.ok(note, 'no note row')
  const r = (await post('/v1/tray/act', { action: 'dismiss', itemId: note.id })).body
  assert.equal(r.isOk, true, r.message)
  assert.equal(r.shouldRaise, false)
  assert.ok(!(await get('/v1/tray')).body.items.some(i => i.id === note.id), 'the cached rows were dropped once it was acted on')
  assert.equal((await del('/v1/notes/note-1')).status, 404)
  assert.equal((await post('/v1/tray/act', { action: 'explode', itemId: note.id })).status, 422)
  const gone = (await post('/v1/tray/act', { action: 'go', itemId: 'x:nothing:1' })).body
  assert.equal(gone.isOk, false)
})

test('notes: dismissed by id', async () => {
  const notes = join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'notes')
  w.box.write(join(notes, 'note-2.json'), { title: 'Deploy waiting', message: 'prod', session: 's-mon', pane: '', at: Date.now() })
  assert.equal((await del('/v1/notes/note-2')).status, 204)
  assert.ok(!readdirSync(notes).includes('note-2.json'))
})

// ------------------------------------------------------------ the spec

test('the spec names every route dominusd serves, and no other', () => {
  const dir = join(CONF, 'daemon')
  const served = new Set()
  for (const f of readdirSync(dir).filter(x => x.endsWith('.ts') && !x.endsWith('.test.ts')))
    for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/route\('(GET|POST|PUT|PATCH|DELETE)', '([^']+)'/g)) served.add(`${m[1]} ${m[2]}`)
  served.add('GET /v1/events')
  const specd = new Set(operations.map(o => `${o.method} ${o.path}`))
  assert.deepEqual([...served].filter(r => !specd.has(r)), [], 'served but not in docs/api/openapi.yaml')
  assert.deepEqual([...specd].filter(r => !served.has(r)), [], 'in the spec but not served')
})

// ------------------------------------------------------------ tokens

// A call the coverage check doesn't count: refusals reach no handler.
async function refused(o, headers) {
  const path = o.path.replace(/\{\w+\}/g, 'x')
  const res = await d.call(o.method, path, o.method === 'GET' || o.method === 'DELETE' ? undefined : {}, headers)
  assert.deepEqual(check(o.method, path, res), [], `${o.method} ${path} answered ${res.status}`)
  return res
}
const http = operations.filter(o => o.path !== '/v1/events')

test('tokens: your token is yours alone, and every operation but health wants one', async () => {
  const file = join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'api.token')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.match(readFileSync(file, 'utf8'), /^[\w-]{40,}\n$/)
  for (const o of http) {
    const none = await refused(o, { authorization: '' })
    const wrong = await refused(o, { authorization: 'Bearer not-a-token' })
    if (o.path === '/v1/health') {
      assert.equal(none.status, 200)
      continue
    }
    assert.deepEqual([none.status, wrong.status], [401, 401], `${o.method} ${o.path}`)
    assert.equal(none.body.type, 'unauthorized')
  }
  const events = await new Promise((resolve, reject) => {
    const req = request({ socketPath: w.sock, path: '/v1/events' }, res => {
      resolve(res.statusCode)
      res.destroy()
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(events, 401)
})

test('tokens: a minted one reads and acts, and is refused what goes out under your name', async () => {
  const minted = await post('/v1/tokens', { name: 'mcp', scopes: ['read', 'act'] })
  assert.equal(minted.status, 201)
  const agent = { authorization: `Bearer ${minted.body.token}` }
  for (const o of http) {
    const scope = o.op['x-scope']
    if (scope === 'read' || scope === 'act' || scope === 'public') continue
    const r = await refused(o, agent)
    assert.equal(r.status, 403, `${o.method} ${o.path} (${scope})`)
    assert.equal(r.body.type, 'forbidden')
  }
  assert.equal((await d.call('GET', '/v1/snapshot', undefined, agent)).status, 200)
  // The tray's own buttons: answering a prompt needs approve.
  const allow = await d.call('POST', '/v1/tray/act', { action: 'allow', itemId: 'p:s-perm:x' }, agent)
  assert.deepEqual([allow.status, allow.body.type], [403, 'forbidden'])
  // No token with more than read and act, nor more than its caller's.
  assert.equal((await post('/v1/tokens', { name: 'x', scopes: ['approve'] })).status, 422)
  assert.equal((await post('/v1/tokens', { name: 'x', scopes: [] })).status, 422)
  // A name it would have to cut couldn't revoke it: refused whole.
  assert.equal((await post('/v1/tokens', { name: 'x'.repeat(81), scopes: ['read'] })).status, 422)
  assert.equal((await refused(operationOf('POST', '/v1/tokens'), agent)).status, 403)
  // Listed without its secret, and revoked at once.
  const listed = (await get('/v1/tokens')).body.tokens
  assert.deepEqual(listed.map(t => [t.name, t.scopes]), [['mcp', ['read', 'act']]])
  assert.ok(!JSON.stringify(listed).includes(minted.body.token))
  assert.equal((await del('/v1/tokens/mcp')).status, 204)
  assert.equal((await d.call('GET', '/v1/snapshot', undefined, agent)).status, 401)
  assert.equal((await del('/v1/tokens/mcp')).status, 404)
})

test("tokens: the MCP server's token is bound to its caller, reaches only its tools' routes, and sees only its own agent's proposals and notes", async () => {
  const file = join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'mcp.token')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const auth = { authorization: `Bearer ${readFileSync(file, 'utf8').trim()}` }
  const mcp = { ...auth, 'dominus-caller': String(w.monPid) }
  // Every other route is refused, whatever its scope, the stream too.
  for (const o of http.filter(o => !BOUND_ROUTES.has(`${o.method} ${o.path}`))) {
    const r = await refused(o, mcp)
    assert.deepEqual([r.status, r.body.type], [403, 'forbidden'], `${o.method} ${o.path}`)
  }
  const stream = await new Promise((resolve, reject) => {
    const req = request({ socketPath: w.sock, path: '/v1/events', headers: mcp }, res => {
      resolve(res.statusCode)
      res.destroy()
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(stream, 403)
  // No caller, one that isn't a pid, one no agent has, one four agents share.
  const shared = w.env.E2E_AGENT_PID
  for (const caller of [undefined, 'x', '1', shared]) {
    const r = await call('GET', '/v1/snapshot', undefined, caller ? { ...auth, 'dominus-caller': caller } : auth)
    assert.deepEqual([r.status, r.body.type], [403, 'unknown-caller'], String(caller))
  }

  // Another agent's proposal and note, beside s-mon's (whose first ones
  // earlier tests settled).
  const run = join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub')
  w.box.write(join(run, 'approvals', '1008-retry-mon.json'), { id: '1008-retry-mon', kind: 'retry', status: 'pending', at: Date.now(), title: 'Yours', claude_session: 's-mon' })
  w.box.write(join(run, 'approvals', '1009-reply-perm.json'), { id: '1009-reply-perm', kind: 'reply', status: 'pending', at: Date.now(), title: 'Not yours', claude_session: 's-perm' })
  w.box.write(join(run, 'notes', 'note-perm.json'), { title: 'Not yours', message: 'flaky', session: 's-perm', pane: '', at: Date.now() })
  try {
    const all = (await get('/v1/snapshot')).body
    assert.ok(all.proposals.some(p => p.id === '1009-reply-perm'))
    // Its agent, found as the tray finds it, for Approvals' Go.
    assert.equal(all.notes.find(n => n.file === 'note-perm')?.agentId, 's-perm')
    const mine = (await call('GET', '/v1/snapshot', undefined, mcp)).body
    assert.equal(mine.agents.length, all.agents.length)
    assert.deepEqual(mine.counts, all.counts)
    assert.ok(mine.proposals.some(p => p.id === '1008-retry-mon'))
    assert.ok(mine.proposals.every(p => p.agentId === 's-mon'))
    assert.ok(mine.handed.every(p => p.agentId === 's-mon'))
    assert.ok(!mine.notes.some(n => n.file === 'note-perm'))
    const listed = (await call('GET', '/v1/proposals', undefined, mcp)).body
    assert.deepEqual(listed.proposals.map(p => p.id), mine.proposals.map(p => p.id))
    assert.equal((await call('GET', '/v1/proposals/1009-reply-perm', undefined, mcp)).status, 404)
    assert.equal((await call('GET', '/v1/proposals/1008-retry-mon', undefined, mcp)).status, 200)
    assert.equal((await call('DELETE', '/v1/notes/note-perm', undefined, mcp)).status, 404)
    assert.ok(readdirSync(join(run, 'notes')).includes('note-perm.json'))

    // A note of its own, named for s-mon from dominusd's record of it.
    const made = await call('POST', '/v1/notes', { title: 'gad #77', message: 'Pipeline failed\non test:unit' }, mcp)
    assert.equal(made.status, 201)
    assert.equal(made.body.message, 'Pipeline failed on test:unit')
    const written = JSON.parse(readFileSync(join(run, 'notes', `${made.body.id}.json`), 'utf8'))
    assert.deepEqual([written.session, written.title], ['s-mon', 'gad #77'])
    assert.ok((await call('GET', '/v1/snapshot', undefined, mcp)).body.notes.some(n => n.file === made.body.id))
    assert.equal((await call('DELETE', `/v1/notes/${made.body.id}`, undefined, mcp)).status, 204)
    // What it refuses: a field it doesn't know, too long, empty, and any
    // token with no agent to name.
    for (const body of [{ title: 't', message: 'm', session: 's-perm' }, { title: 'x'.repeat(121), message: 'm' }, { title: 't', message: '' }, { message: 'm' }]) {
      assert.equal((await call('POST', '/v1/notes', body, mcp)).status, 422, JSON.stringify(body))
    }
    const yours = await post('/v1/notes', { title: 't', message: 'm' })
    assert.deepEqual([yours.status, yours.body.type], [403, 'unknown-caller'])
  } finally {
    rmSync(join(run, 'approvals', '1008-retry-mon.json'), { force: true })
    rmSync(join(run, 'approvals', '1009-reply-perm.json'), { force: true })
    rmSync(join(run, 'notes', 'note-perm.json'), { force: true })
  }
})

test('proposals made through the API: an agent proposes, may not approve what asks, withdraws its own, and no one else can', async () => {
  const token = readFileSync(join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'mcp.token'), 'utf8').trim()
  const mcp = { authorization: `Bearer ${token}`, 'dominus-caller': String(w.monPid) }
  const made = await call('POST', '/v1/proposals', { kind: 'jira', ticket: 'ENG-7', body: 'Tested: **it works**.' }, mcp)
  assert.equal(made.status, 201, JSON.stringify(made.body))
  assert.deepEqual([made.body.kind, made.body.status, made.body.policy, made.body.replaced], ['jira', 'pending', 'ask', null])
  const file = JSON.parse(readFileSync(join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'approvals', `${made.body.id}.json`), 'utf8'))
  assert.deepEqual([file.claude_session, file.session, file.script], ['s-mon', 's-mon', undefined])
  // The same thing proposed again replaces it.
  const again = await call('POST', '/v1/proposals', { kind: 'jira', ticket: 'ENG-7', body: 'Tested again.' }, mcp)
  assert.equal(again.body.replaced, made.body.id)
  assert.ok((await call('GET', '/v1/proposals', undefined, mcp)).body.proposals.some(p => p.id === again.body.id))
  // A Jira comment always asks: the agent can't approve it itself.
  const self = await call('POST', `/v1/proposals/${again.body.id}/self-approve`, {}, mcp)
  assert.deepEqual([self.status, self.body.type], [403, 'policy'])
  // Refusals: a kind it doesn't know, a field missing, your token (no agent).
  assert.equal((await call('POST', '/v1/proposals', { kind: 'merge' }, mcp)).status, 422)
  assert.equal((await call('POST', '/v1/proposals', { kind: 'jira', ticket: 'ENG-7' }, mcp)).body.errors[0].field, 'body')
  assert.equal((await post('/v1/proposals', { kind: 'jira', ticket: 'ENG-7', body: 'x' })).status, 403)
  assert.equal((await post(`/v1/proposals/${again.body.id}/withdraw`)).status, 403)
  // Another agent's isn't there to withdraw.
  assert.equal((await call('POST', '/v1/proposals/1009-nobody/withdraw', {}, mcp)).status, 404)
  assert.equal((await call('POST', `/v1/proposals/${again.body.id}/withdraw`, {}, mcp)).status, 204)
  assert.equal((await call('GET', `/v1/proposals/${again.body.id}`, undefined, mcp)).status, 404)
})

test('tokens: every operation names the scope its route declares', () => {
  const declared = new Map()
  for (const f of readdirSync(join(CONF, 'daemon')).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
    for (const m of readFileSync(join(CONF, 'daemon', f), 'utf8').matchAll(/route\('(\w+)', '([^']+)', '(\w+)'/g)) declared.set(`${m[1]} ${m[2]}`, m[3])
  }
  declared.set('GET /v1/events', 'read')
  for (const o of operations) assert.equal(o.op['x-scope'], declared.get(`${o.method} ${o.path}`), `${o.method} ${o.path}`)
  assert.equal(declared.size, operations.length)
})

test('a request it cannot read, or a proposal with a field of the wrong type, never takes dominusd down', async () => {
  // A target URL refuses (Node's parser takes it): 400, without a token.
  const status = await new Promise((resolve, reject) => {
    const req = request({ socketPath: w.sock, path: '//[' }, res => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(status, 400)
  // $TMUX, read as text, given as a number: dropped, and the snapshot built.
  const odd = join(w.env.XDG_RUNTIME_DIR, 'agent-hub', 'approvals', 'odd-1.json')
  writeFileSync(odd, JSON.stringify({ id: 'odd-1', kind: 'push', status: 'pending', tmux: 1, pane: 5, claude_session: 'nobody' }))
  try {
    assert.equal((await get('/v1/snapshot')).status, 200)
    assert.equal((await get('/v1/proposals')).status, 200)
  } finally {
    rmSync(odd, { force: true })
  }
  assert.equal((await get('/v1/health')).status, 200)
})

test('every operation in the spec was called', () => {
  called.add('GET /v1/events')
  assert.deepEqual(operations.map(o => `${o.method} ${o.path}`).filter(k => !called.has(k)), [])
})
