import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { CHOICES, QUESTIONS, chatIn, parserTalk, reply, said, uses } from './chat-world.mjs'
import { check } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d

async function call(method, path, body) {
  const res = await d.call(method, path, body)
  assert.deepEqual(check(method, path, res), [], `${method} ${path} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`)
  return res
}
async function until(what, fn, end = Date.now() + 15_000) {
  const v = await fn()
  if (v) return v
  if (Date.now() > end) assert.fail(`timed out waiting for ${what}`)
  // ast-grep-ignore: fixed-wait
  await sleep(100)
  return until(what, fn, end)
}
const chat = (id, query = '') => call('GET', `/v1/agents/${id}/chat${query}`)
const items = async id => (await chat(id)).body.items
const stateOf = async id => (await call('GET', '/v1/agents')).body.agents.find(a => a.id === id)
const waits = id => until(`${id} to wait`, async () => (await stateOf(id))?.state === 'needs')
const askOf = async id => (await call('GET', `/v1/agents/${id}/chat/ask`)).body.ask
const bash = { command: 'npm test -- checkout', description: 'Run the checkout tests' }
const perm = more => ({ id: 's-perm', job: 'job-perm', folder: 'api', status: 'waiting', entries: [said('Find the flaky test'), uses('b1', 'Bash', bash)], permission: { id: 'b1', command: bash.command, choices: CHOICES }, ...more })

before(async () => {
  w = await world()
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

test('the talk comes whole, then only what changed', async () => {
  chatIn(w, { id: 's-work', job: 'job-work', folder: 'web', status: 'busy', entries: parserTalk })
  const first = (await chat('s-work')).body
  assert.equal(first.isWhole, true)
  assert.deepEqual(first.items.map(i => i.kind), ['you', 'tool', 'tool', 'agent', 'tool', 'tool'])
  assert.deepEqual([first.items[4].add, first.items[4].del, first.items[5].note], [2, 1, '12 passed (0.8s)'])
  const next = (await chat('s-work', `?since=${encodeURIComponent(first.version)}`)).body
  assert.deepEqual([next.isWhole, next.items], [false, []])
  assert.equal((await chat('s-nobody')).status, 404)
})

test('a message is typed into the agent’s own prompt, whole, also a skill on several lines', async () => {
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')] })
  const sent = await call('POST', '/v1/agents/s-done/chat', { text: '/dominus:check ENG-1;\nand “this” too;' })
  assert.deepEqual(sent.body, { isOk: true, message: '', isMenu: false })
  const last = await until('the message', async () => (await items('s-done')).find(i => i.kind === 'you'))
  assert.deepEqual([last.command, last.text], ['/dominus:check', 'ENG-1;\nand “this” too;'])
  assert.equal((await call('POST', '/v1/agents/s-done/chat', { text: ' ' })).status, 422)
})

test('a command that opens a menu says so, and text left in the terminal is not sent', async () => {
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')] })
  assert.equal((await call('POST', '/v1/agents/s-done/chat', { text: '/model' })).body.isMenu, true)
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')], typed: 'half a tho' })
  const refused = (await call('POST', '/v1/agents/s-done/chat', { text: 'hello' })).body
  assert.equal(refused.isOk, false)
  assert.match(refused.message, /unsent text/)
  assert.deepEqual((await items('s-done')).filter(i => i.kind === 'you'), [])
})

test('a permission prompt shows the whole command and its own choices, and takes only one of those', async () => {
  chatIn(w, perm())
  await waits('s-perm')
  const ask = await askOf('s-perm')
  assert.deepEqual(ask, { kind: 'permission', id: ask.id, tool: 'Bash', what: bash.command, about: bash.description, isScreen: false, choices: CHOICES.map((label, i) => ({ n: i + 1, label })) })
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/choose', { id: ask.id, n: 9 })).body.isOk, false)
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/choose', { id: ask.id, n: 1 })).body.isOk, true)
  await until('the command to run', async () => (await items('s-perm')).some(i => i.state === 'done'))
  await until('it to work on', async () => (await stateOf('s-perm')).state === 'working')
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/choose', { id: ask.id, n: 1 })).status, 409)
  assert.equal(await askOf('s-perm'), null)
})

test('Yes to one command never allows the next, though both say Yes', async () => {
  chatIn(w, perm())
  await waits('s-perm')
  const { id } = await askOf('s-perm')
  const next = { command: 'rm -rf build', description: 'Clear the build' }
  chatIn(w, perm({ entries: [said('Find the flaky test'), uses('b2', 'Bash', next)], permission: { id: 'b2', command: next.command, choices: CHOICES } }))
  const r = await call('POST', '/v1/agents/s-perm/chat/choose', { id, n: 1 })
  assert.equal(r.body.isOk, false)
  assert.match(r.body.message, /answered or replaced/)
  assert.equal((await items('s-perm')).find(i => i.kind === 'tool').state, 'running', 'nothing was pressed')
})

test('a prompt whose command isn’t in the transcript yet shows as its terminal has it', async () => {
  chatIn(w, perm({ entries: [said('Find the flaky test')] }))
  await waits('s-perm')
  const ask = await askOf('s-perm')
  assert.deepEqual([ask.kind, ask.isScreen, ask.choices.length], ['permission', true, 3])
  assert.match(ask.what, /npm test -- checkout/)
})

test('a message to an agent that asks permission denies it first', async () => {
  chatIn(w, perm())
  await waits('s-perm')
  assert.equal((await call('POST', '/v1/agents/s-perm/chat', { text: 'Run only one test' })).body.isOk, true)
  const now = await until('the message', async () => {
    const all = await items('s-perm')
    return all.at(-1).kind === 'you' && all.at(-1).text === 'Run only one test' && all
  })
  assert.deepEqual(now.map(i => [i.kind, i.state]), [['you', undefined], ['tool', 'failed'], ['notice', undefined], ['you', undefined]])
})

test('several questions are answered in one go', async () => {
  chatIn(w, { id: 's-perm', job: 'job-perm', folder: 'api', status: 'waiting', entries: [uses('ask', 'AskUserQuestion', { questions: QUESTIONS })], asked: 'ask', questions: QUESTIONS })
  await waits('s-perm')
  const ask = await askOf('s-perm')
  assert.deepEqual([ask.kind, ask.id, ask.questions.map(q => q.isMany)], ['question', 'ask', [false, true]])
  const few = await call('POST', '/v1/agents/s-perm/chat/answers', { id: 'ask', answers: [{ picks: [1], other: '' }] })
  assert.equal(few.status, 422)
  const r = await call('POST', '/v1/agents/s-perm/chat/answers', { id: 'ask', answers: [{ picks: [1], other: '' }, { picks: [0, 1], other: '' }] })
  assert.deepEqual(r.body, { isOk: true, message: '' })
  const done = await until('the answers', async () => (await items('s-perm')).find(i => i.answers?.some(Boolean)))
  assert.deepEqual(done.answers, ['Fake the clock', 'Checkout, Login'])
})

test('a question only the terminal shows is answered as shown', async () => {
  chatIn(w, { id: 's-perm', job: 'job-perm', folder: 'api', status: 'waiting', entries: [said('Go')], asked: 'ask', questions: QUESTIONS.slice(0, 1) })
  await waits('s-perm')
  const ask = await askOf('s-perm')
  assert.deepEqual([ask.kind, ask.questions[0].question, ask.questions[0].options.length], ['question', QUESTIONS[0].question, 3])
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/answers', { id: 'shown-other', answers: [{ picks: [0], other: '' }] })).status, 409)
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/answers', { id: ask.id, answers: [{ picks: [0], other: '' }] })).body.isOk, true)
  await until('it to work on', async () => (await stateOf('s-perm')).state === 'working')
})

test('Stop presses Esc in a turn, and does nothing to an idle agent', async () => {
  chatIn(w, perm())
  await waits('s-perm')
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/stop')).body.isOk, true)
  await until('the interruption', async () => (await items('s-perm')).some(i => i.kind === 'notice'))
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')] })
  await until('it to be idle', async () => ['done', 'idle'].includes((await stateOf('s-done')).state))
  assert.equal((await call('POST', '/v1/agents/s-done/chat/stop')).body.isOk, true)
  assert.deepEqual((await items('s-done')).map(i => i.kind), ['agent'])
})

test('the / list is Claude Code’s own for the agent’s folder', async () => {
  const { commands } = (await call('GET', '/v1/agents/s-done/commands')).body
  const found = commands.find(c => c.name === 'dominus:check')
  assert.deepEqual(found, { name: 'dominus:check', what: 'Review and test one change in a single run', args: '[ticket | PR | branch]', from: 'dominus', aliases: [] })
  assert.ok(!commands.some(c => c.name === 'agents'))
  const asked = w.calls('claude-calls').filter(c => c.args.includes('stream-json'))
  assert.deepEqual(asked.map(c => c.cwd), [join(w.root, 'projects', 'api')])
})

test('a stopped agent can be read, and takes no message', async () => {
  assert.equal((await chat('s-stopped')).body.items[0].text, 'Run the nightly checks')
  const r = await call('POST', '/v1/agents/s-stopped/chat', { text: 'hello' })
  assert.equal(r.status, 409)
})
