import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { REPO } from '../harness.mjs'
import { asker, until } from './ask.mjs'
import { changeJobs } from './jobs.mjs'
import { checkOpened } from './openapi.mjs'
import { world } from './world.mjs'

const ID = 'd'.repeat(32)
const AGENT = 's-browse'
const JOB = 'job-browse'

const CHROME = `#!${process.execPath}
import { Socket } from 'node:net'
import { fakeChrome } from ${JSON.stringify(join(REPO, 'tests/fixtures/fake-chrome.ts'))}
import { messageReader } from ${JSON.stringify(join(REPO, 'backend/services/browser/chrome.ts'))}
const { chrome } = fakeChrome()
const out = new Socket({ fd: 4, readable: false })
chrome.listen(message => out.write(message + '\\0'), () => {})
new Socket({ fd: 3, writable: false }).on('data', messageReader(message => chrome.send(message)))
`

let w
let d
let api
let agent
let chrome

before(async () => {
  w = await world()
  chrome = join(w.root, 'chrome.mjs')
  w.env.DOMINUS_CHROME = chrome
  agent = spawn('sleep', ['86405'], { stdio: 'ignore' })
  const cwd = join(w.root, 'projects', 'api')
  const now = Date.now()
  const settings = JSON.stringify({ env: { DOMINUS_BROWSER: ID } })
  w.box.write(join(w.box.claude, 'sessions', `${AGENT}.json`), { sessionId: AGENT, pid: agent.pid, cwd, kind: 'bg', jobId: JOB, status: 'idle', startedAt: now, statusUpdatedAt: now })
  changeJobs(w.root, jobs => jobs.push({ kind: 'background', id: JOB, sessionId: AGENT, name: 'browse', cwd, startedAt: now, pid: agent.pid }))
  const record = join(w.box.claude, 'jobs', JOB, 'state.json')
  w.box.write(record, { ...JSON.parse(readFileSync(record, 'utf8')), respawnFlags: ['--settings', settings] })
  d = await w.dominusd()
  api = asker(d)
  await until('the agent with a browser', async () => (await api.snapshot()).agents.find(a => a.id === AGENT)?.hasBrowser)
})
after(async () => {
  agent?.kill('SIGKILL')
  await w?.close()
})

const input = events => api.post(`/v1/agents/${AGENT}/browser/input`, { events })

test('browser: the stream says what the browser does as input starts it', async () => {
  const path = `/v1/agents/${AGENT}/browser/stream`
  const stream = d.events(path)
  const state = pred => stream.until(e => e.event === 'state' && pred(e.data))
  try {
    await state(s => !s.isRunning && s.problem === null)
    assert.deepEqual(checkOpened(path, stream.res()), [])

    const refused = await input([{ type: 'evaluate' }])
    assert.deepEqual([refused.status, refused.body.type], [422, 'invalid'])

    const missing = await input([{ type: 'navigate', url: 'example.com' }])
    assert.deepEqual([missing.status, missing.body.type], [503, 'browser'])
    await state(s => s.problem === 'failed')

    w.box.write(chrome, CHROME)
    chmodSync(chrome, 0o755)
    assert.equal((await input([{ type: 'navigate', url: 'example.com' }])).status, 204)
    const { data } = await state(s => s.isRunning && s.tabs.length > 0)
    assert.equal(data.problem, null)
  } finally {
    stream.stop()
  }
})

test('browser: no agent, no stream', async () => {
  assert.equal((await api.get('/v1/agents/nobody/browser/stream')).status, 404)
})
