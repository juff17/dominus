import assert from 'node:assert/strict'
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { applied } from '../../backend/core/changes.ts'
import { REPO_NAME } from '../fixtures/names.ts'
import { asAgentOf, asker, until } from './ask.mjs'
import { linesOf, transcriptIn } from './chat-world.mjs'
import { changeJobs } from './jobs.mjs'
import { world } from './world.mjs'

let w
let d
let api

before(async () => {
  w = await world({ pushesTo: 'github.com/jd/gizmo' })
  d = await w.dominusd()
  api = asker(d)
  assert.equal((await api.post('/v1/prs/refresh?wait=true')).body.isOk, true)
  assert.equal((await api.post('/v1/tickets/refresh?wait=true')).body.isOk, true)
})
after(async () => {
  await w?.close()
})

const QUIET_MS = 1500
const TIMED = new Set(['/v1/pipelines', '/v1/pipelines/{pipelineKey}/jobs', '/v1/history/{agentId}/links', '/v1/search'])

async function follow() {
  const stream = d.events('/v1/events?changes=true')
  await stream.until(e => e.event === 'snapshot')
  const seen = () => stream.events.filter(e => e.event !== 'actionResult')
  const state = () => seen().slice(1).reduce((held, { event, data }) => {
    assert.equal(event, 'changes', 'only the first message is whole')
    assert.deepEqual([data.run, data.seq], [held.run, held.seq + 1], 'no number is skipped')
    const next = applied(held, data)
    assert.ok(next, `message ${data.seq} does not fit the state before it`)
    return { ...next, run: data.run, seq: data.seq }
  }, seen()[0].data)
  const readsAfter = async (act, wanted) => {
    const from = seen().length
    await act()
    const named = () => [...new Set(seen().slice(from).flatMap(e => e.data.reads))].sort()
    await until(`${wanted} to be named, not ${named()}`, () => wanted.every(r => named().includes(r)))
    return named().filter(r => !TIMED.has(r))
  }
  return { state, readsAfter, seen, stop: stream.stop }
}

test('each action names the reads it makes out of date, and no others', async () => {
  const app = await follow()
  try {
    let last = { n: 0, at: 0 }
    await until('the world to settle', () => {
      if (app.seen().length !== last.n) last = { n: app.seen().length, at: performance.now() }
      return performance.now() - last.at > QUIET_MS
    }, 30_000)
    let todo
    const add = async () => void (todo = (await api.post('/v1/todos', { title: 'Told', folder: join(w.root, 'projects', 'web') })).body)
    assert.deepEqual(await app.readsAfter(add, ['/v1/todos']), ['/v1/repos', '/v1/todos'])
    assert.deepEqual(await app.readsAfter(() => api.del(`/v1/todos/${todo.id}`), ['/v1/todos']), ['/v1/repos', '/v1/todos'])

    const file = join(w.root, 'projects', 'web', 'login.js')
    writeFileSync(file, 'export const path = "/"\n')
    const view = () => api.put('/v1/agents/s-work/marks', { viewed: { paths: ['login.js'] } })
    const shows = ['/v1/agents/s-work/changes', '/v1/proposals/{proposalId}/diff']
    assert.deepEqual(await app.readsAfter(view, shows), shows, 'that agent’s files, and the pushes that show them')

    const id = '1006-comment-gizmo'
    const rejected = await app.readsAfter(() => api.post(`/v1/proposals/${id}/reject`), [`/v1/proposals/${id}`, '/v1/approval-history', '/v1/proposals', '/v1/monitors', '/v1/prs', '/v1/pipelines'])
    assert.ok(!rejected.some(r => /todos|tickets$|settings|hub|jira|proposals\/100[1-57]/.test(r)), rejected.join())
  } finally {
    app.stop()
  }
})

test('an agent that works, or is renamed, makes no list of PRs, monitors or tickets out of date', async () => {
  const app = await follow()
  try {
    const file = join(w.box.claude, 'sessions', 's-done.json')
    const session = more => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...more }))
    const shown = () => app.state().agents.find(a => a.id === 's-done')
    const from = app.seen().length
    session({ status: 'busy', statusUpdatedAt: Date.now() })
    await until('the app to hear it works', () => shown().state === 'working')
    session({ status: 'idle', statusUpdatedAt: Date.now(), name: 'login-again' })
    await until('the app to hear its name', () => shown().title === 'login-again' && shown().state !== 'working')
    const named = app.seen().slice(from).flatMap(e => e.data.reads)
    assert.deepEqual(named.filter(r => /^\/v1\/(monitors|prs|tickets)/.test(r)), [])
  } finally {
    app.stop()
  }
})

const ok = async sent => {
  const r = await sent
  assert.ok(r.status < 300 && r.body?.isOk !== false, JSON.stringify(r.body))
}

const monitorSays = told =>
  appendFileSync(transcriptIn(w, 's-mon', 'api'), linesOf([{ type: 'queue-operation', operation: 'enqueue', timestamp: new Date().toISOString(), content: `<task-notification>\n<task-id>t1</task-id>\n${told}\n</task-notification>` }]))

test('a setting, a ticket refresh, a monitor and a mark on a push make the screens that show them out of date', async () => {
  const app = await follow()
  try {
    await app.readsAfter(() => ok(api.call('PATCH', '/v1/settings', { 'approvals.flags': true })), ['/v1/settings', '/v1/terminal', '/v1/logins', '/v1/prs', '/v1/pipelines', '/v1/tickets', '/v1/tickets/fields', '/v1/watchers', '/v1/automations'])
    await app.readsAfter(() => ok(api.post('/v1/tickets/refresh?wait=true')), ['/v1/tickets', '/v1/tickets/{ticketKey}/details', '/v1/tickets/{ticketKey}/context', '/v1/tickets/fields'])
    await app.readsAfter(() => monitorSays('<summary>Monitor event: "PR #77 pipeline"</summary>\n<event>[pipeline] failed for aaaaaaaa in 5m, 1 of 2 checks failed</event>'), ['/v1/monitors'])
    await app.readsAfter(() => monitorSays('<status>killed</status>\n<summary>Monitor "PR #77 pipeline" stopped</summary>'), ['/v1/monitors', '/v1/prs'])

    const push = '/v1/proposals/1001-push-gizmo'
    const shows = ['/v1/agents/s-mon/changes', '/v1/proposals/{proposalId}/diff']
    const mark = body => ok(api.put(`${push}/marks`, body))
    await app.readsAfter(() => mark({ viewed: { paths: ['log.js'] } }), shows)
    const text = readFileSync(join(w.root, 'projects', REPO_NAME, 'log.js'), 'utf8').trimEnd()
    await w.save('agent-hub/flags/s-mon.json', { at: 1, files: {}, flags: [{ path: 'log.js', start: 1, end: 1, kind: 'rule', why: 'Logs a message', text }] })
    const flag = async () => (await api.get(`${push}/diff`)).body.files.find(f => f.path === 'log.js').review.flags[0]
    const { id: flagId } = await flag()
    await app.readsAfter(() => mark({ reviewed: { flagId } }), shows)
    assert.equal((await flag()).isReviewed, true)
    await app.readsAfter(() => ok(api.call('PUT', '/v1/flags', { flags: [] }, asAgentOf(w))), shows)
  } finally {
    app.stop()
  }
})

test('after a restart the first message is whole, from another run', async () => {
  const app = await follow()
  const { run } = app.state()
  app.stop()
  await new Promise(resolve => {
    d.child.once('exit', resolve)
    d.child.kill('SIGTERM')
  })
  d = await w.dominusd()
  api = asker(d)
  const again = await follow()
  try {
    assert.notEqual(again.state().run, run)
  } finally {
    again.stop()
  }
})

test('switched off in settings.json, every message is whole again, with its number and the reads', async () => {
  const settings = w.env.AGENT_HUB_SETTINGS
  const had = readFileSync(settings, 'utf8')
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(had), 'api.sendChanges': false }))
  const stream = d.events('/v1/events?changes=true')
  try {
    await stream.until(e => e.event === 'snapshot')
    await api.post('/v1/todos', { title: 'Whole', folder: join(w.root, 'projects', 'web') })
    const told = await stream.until(e => e.data.reads?.includes('/v1/todos'))
    assert.equal(told.event, 'snapshot')
    assert.ok(told.data.agents.length && told.data.seq > 1)
    assert.equal((await api.get('/v1/agents/s-work/chat')).body.isWatched, false, 'the app asks for chat news by itself, as each line would send the whole state')
    assert.ok(!stream.events.some(e => e.event === 'changes'))
  } finally {
    stream.stop()
    writeFileSync(settings, had)
  }
})

test('the state built from the changes is the whole state a new read gives, also after an agent closes', async () => {
  const app = await follow()
  try {
    const same = async () => {
      const { revs: _, ...whole } = (await api.get('/v1/snapshot')).body
      await until('the last change', () => app.state().seq >= whole.seq)
      if (app.state().seq === whole.seq) assert.deepEqual(app.state(), whole)
      return app.state().seq === whole.seq
    }
    await until('a first comparison', same)
    const reads = await app.readsAfter(async () => {
      assert.equal((await api.post('/v1/agents/s-done/close', {})).body.isOk, true)
      changeJobs(w.root, jobs => jobs.splice(jobs.findIndex(j => j.sessionId === 's-done'), 1))
      rmSync(join(w.box.claude, 'sessions', 's-done.json'))
    }, ['/v1/history'])
    assert.ok(!reads.some(r => ['/v1/settings', '/v1/todos', '/v1/watchers', '/v1/jira'].includes(r)), `closing an agent read ${reads}`)
    await until('the agent gone', () => !app.state().agents.some(a => a.id === 's-done'))
    await until('a comparison after it closed', same)
    const [first, ...later] = app.seen().map(e => JSON.stringify(e.data).length)
    assert.ok(Math.max(...later) < first / 2, `a change of ${Math.max(...later)} bytes against ${first} for the whole state`)
  } finally {
    app.stop()
  }
})
