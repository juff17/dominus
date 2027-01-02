import assert from 'node:assert/strict'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { CHOICES, QUESTIONS, chatIn, got, linesOf, parserTalk, plans, reply, said, subagentIn, task, transcriptIn, uses } from './chat-world.mjs'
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
const asks = async o => {
  const since = chatIn(w, o)
  await until(`${o.id} to wait`, async () => {
    const a = await stateOf(o.id)
    return a?.state === 'needs' && a.since === since
  })
}
const askOf = async id => (await call('GET', `/v1/agents/${id}/chat/ask`)).body.ask
const bash = { command: 'npm test -- checkout', description: 'Run the checkout tests' }
const perm = more => ({ id: 's-perm', job: 'job-perm', folder: 'api', status: 'waiting', entries: [said('Find the flaky test'), uses('b1', 'Bash', bash)], permission: { id: 'b1', ...bash, choices: CHOICES }, ...more })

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
  assert.equal((await chat('s-work', '?before=-1')).status, 422)
})

test('a new line in a chat that was asked for is named on the stream, and one in another chat is not', async () => {
  chatIn(w, { id: 's-work', job: 'job-work', folder: 'web', status: 'busy', entries: parserTalk })
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')] })
  const first = (await chat('s-work')).body
  assert.equal(first.isWatched, true)
  const stream = d.events('/v1/events?changes=true')
  const reads = () => stream.events.flatMap(e => e.data.reads ?? [])
  try {
    await stream.until(e => e.event === 'snapshot')
    appendFileSync(transcriptIn(w, 's-done', 'api'), linesOf([reply('Not on screen.')]))
    appendFileSync(transcriptIn(w, 's-work', 'web'), linesOf([reply('One more thing.')]))
    await stream.until(e => e.data.reads?.includes('/v1/agents/s-work/chat'))
    const { isWhole, items: news } = (await chat('s-work', `?since=${encodeURIComponent(first.version)}`)).body
    assert.deepEqual([isWhole, news.map(i => i.text)], [false, ['One more thing.']])
    assert.ok(!reads().includes('/v1/agents/s-done/chat'))
  } finally {
    stream.stop()
  }
})

test('the talk carries the agent’s tasks and subagents, and each subagent’s own conversation', async () => {
  subagentIn(w, { id: 's-work', folder: 'web', agent: 'agent-1', call: 'a1', name: 'Check the callers', entries: [said('Find every caller'), uses('g1', 'Grep', { pattern: 'parse' })] })
  const talk = { id: 's-work', job: 'job-work', folder: 'web', status: 'busy', entries: [said('Fix it'), ...plans('Fix the loop', 'Add a test'), ...task(1, 'in_progress'), uses('a1', 'Agent', { description: 'Check the callers', prompt: 'Find every caller' }), got('a1', 'Launched')] }
  chatIn(w, talk)
  const { body } = await chat('s-work')
  assert.deepEqual(body.tasks.map(x => [x.text, x.state]), [['Fix the loop', 'doing'], ['Add a test', 'todo']])
  assert.deepEqual(body.agents.map(x => [x.id, x.state, x.doing]), [['agent-1', 'working', 'Grep parse']])
  const own = (await chat('s-work', '?subagent=agent-1')).body
  assert.deepEqual(own.items.map(i => i.kind), ['you', 'tool'])
  assert.equal((await chat('s-work', '?subagent=agent-9')).status, 404)
  const stream = d.events('/v1/events?changes=true')
  try {
    await stream.until(e => e.event === 'snapshot')
    assert.equal((await chat('s-work', '?subagent=agent-1')).body.isWatched, true)
    appendFileSync(join(transcriptIn(w, 's-work', 'web').replace(/\.jsonl$/, ''), 'subagents', 'agent-1.jsonl'), linesOf([{ ...reply('Two callers.'), isSidechain: true }]))
    await stream.until(e => e.data.reads?.includes('/v1/agents/s-work/chat'))
    assert.deepEqual((await chat('s-work', '?subagent=agent-1')).body.items.map(i => i.kind), ['you', 'tool', 'agent'])
  } finally {
    stream.stop()
  }
  const { startedAt } = await stateOf('s-work')
  chatIn(w, { ...talk, startedAt: Date.now() + 60_000 })
  await until('the subagent of the process before to have stopped', async () => (await chat('s-work')).body.agents[0]?.state === 'stopped')
  chatIn(w, { ...talk, startedAt })
})

test('a message is typed into the agent’s own prompt, whole, also a skill on several lines', async () => {
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')] })
  const sent = await call('POST', '/v1/agents/s-done/chat', { text: '/dominus:check ENG-1;\nand “this” too;' })
  assert.deepEqual(sent.body, { isOk: true, message: '', isMenu: false, isTyped: false })
  const last = await until('the message', async () => (await items('s-done')).find(i => i.kind === 'you'))
  assert.deepEqual([last.command, last.text], ['/dominus:check', 'ENG-1;\nand “this” too;'])
  assert.equal((await call('POST', '/v1/agents/s-done/chat', { text: ' ' })).status, 422)
})

test('images go out with no text, and an empty message without one is refused', async () => {
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')] })
  const images = [{ n: 3, path: '/tmp/shot.png' }]
  assert.equal((await call('POST', '/v1/agents/s-done/chat', { text: '', images })).body.isOk, true)
  const last = await until('the message', async () => (await items('s-done')).find(i => i.kind === 'you'))
  assert.deepEqual([last.text, last.images], ['', 1])
  assert.equal((await call('POST', '/v1/agents/s-done/chat', { text: '', images: [] })).status, 422)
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

test('a menu that a command left open is closed before the next message', async () => {
  for (const command of ['/model', '/config']) {
    chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')] })
    assert.equal((await call('POST', '/v1/agents/s-done/chat', { text: command })).body.isMenu, true)
    const sent = (await call('POST', '/v1/agents/s-done/chat', { text: 'hello' })).body
    assert.deepEqual(sent, { isOk: true, message: '', isTyped: false, isMenu: false }, command)
  }
})

test('numbered choices that no command of the chat opened are left alone', async () => {
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')], menu: 'model' })
  const r = (await call('POST', '/v1/agents/s-done/chat', { text: 'hello' })).body
  assert.equal(r.isOk, false)
  assert.match(r.message, /shows a menu/)
})

test('a shell command half typed in the terminal is left alone', async () => {
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')], isBash: true })
  const r = (await call('POST', '/v1/agents/s-done/chat', { text: 'hello' })).body
  assert.equal(r.isOk, false)
  assert.match(r.message, /shows a menu/)
})

test('closing a panel never goes on to deny a prompt that waited behind it', async () => {
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')], menu: 'search', permission: { id: 'p1', command: 'rm -rf build', choices: CHOICES } })
  const r = (await call('POST', '/v1/agents/s-done/chat', { text: 'hello' })).body
  assert.equal(r.isOk, false)
  assert.match(r.message, /shows a menu/)
  assert.deepEqual((await items('s-done')).filter(i => i.state), [])
})

test('a message that is typed but not taken says where it is, so nobody sends it twice', async () => {
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')], isDeaf: true })
  const r = (await call('POST', '/v1/agents/s-done/chat', { text: 'hello' })).body
  assert.deepEqual([r.isOk, r.isTyped], [false, true])
  assert.match(r.message, /typed in the agent’s terminal but not sent/)
})

test('a permission prompt shows the whole command and its own choices, and takes only one of those', async () => {
  await asks(perm())
  const ask = await askOf('s-perm')
  assert.deepEqual(ask, { kind: 'permission', id: ask.id, tool: 'Bash', what: bash.command, about: bash.description, isScreen: false, choices: CHOICES.map((label, i) => ({ n: i + 1, label })) })
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/choose', { id: ask.id, n: 9 })).body.isOk, false)
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/choose', { id: ask.id, n: 0 })).status, 422)
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/choose', { id: ask.id, n: 1 })).body.isOk, true)
  await until('the command to run', async () => (await items('s-perm')).some(i => i.state === 'done'))
  await until('it to work on', async () => (await stateOf('s-perm')).state === 'working')
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/choose', { id: ask.id, n: 1 })).status, 409)
  assert.equal(await askOf('s-perm'), null)
})

test('Yes to one command never allows the next, though both say Yes', async () => {
  await asks(perm())
  const { id } = await askOf('s-perm')
  const next = { command: 'rm -rf build', description: 'Clear the build' }
  chatIn(w, perm({ entries: [said('Find the flaky test'), uses('b2', 'Bash', next)], permission: { id: 'b2', command: next.command, choices: CHOICES } }))
  const r = await call('POST', '/v1/agents/s-perm/chat/choose', { id, n: 1 })
  assert.equal(r.body.isOk, false)
  assert.match(r.body.message, /answered or replaced/)
  assert.equal((await items('s-perm')).find(i => i.kind === 'tool').state, 'running', 'nothing was pressed')
})

test('the card shows the command on screen, never another one that runs', async () => {
  await asks(perm({ permission: { id: 'b2', command: 'rm -rf build', choices: CHOICES } }))
  const ask = await askOf('s-perm')
  assert.equal(ask.isScreen, true)
  assert.equal(ask.what, 'Bash command\nrm -rf build')
})

test('an agent that Dominus hosts is answered in its own terminal', async () => {
  const folder = join(w.root, 'projects', 'web')
  const started = await call('POST', '/v1/agents?wait=true', { folder, prompt: 'Ask to run npm publish', inWorktree: false, trustFolder: true })
  assert.equal(started.body.isOk, true, started.body.message)
  const { id } = await until('it to ask', async () => (await call('GET', '/v1/agents')).body.agents.find(a => a.jobId === started.body.jobId && a.state === 'needs'))
  const ask = await until('its prompt', () => askOf(id))
  assert.match(ask.what, /npm publish/)
  assert.deepEqual(ask.choices.map(c => c.label), ['Yes', 'No'])
  await call('POST', `/v1/agents/${id}/chat/choose`, { id: ask.id, n: 1 })
  assert.deepEqual(w.calls('keys'), [[id, '1']])
})

test('a prompt whose command isn’t in the transcript yet shows as its terminal has it', async () => {
  await asks(perm({ entries: [said('Find the flaky test')] }))
  const ask = await askOf('s-perm')
  assert.deepEqual([ask.kind, ask.isScreen, ask.choices.length], ['permission', true, 3])
  assert.match(ask.what, /npm test -- checkout/)
})

test('a message to an agent that asks permission denies the prompt you saw, and only that one', async () => {
  await asks(perm())
  const { id } = await askOf('s-perm')
  for (const denies of [undefined, 'another'])
    assert.equal((await call('POST', '/v1/agents/s-perm/chat', { text: 'Too early', ...(denies ? { denies } : {}) })).body.isOk, false)
  assert.equal((await items('s-perm')).at(-1).state, 'running', 'nothing was denied')
  assert.equal((await call('POST', '/v1/agents/s-perm/chat', { text: 'Run only one test', denies: id })).body.isOk, true)
  const now = await until('the message', async () => {
    const all = await items('s-perm')
    return all.at(-1).kind === 'you' && all.at(-1).text === 'Run only one test' && all
  })
  assert.deepEqual(now.map(i => [i.kind, i.state]), [['you', undefined], ['tool', 'failed'], ['notice', undefined], ['you', undefined]])
})

test('several questions are answered in one go', async () => {
  await asks({ id: 's-perm', job: 'job-perm', folder: 'api', status: 'waiting', entries: [uses('ask', 'AskUserQuestion', { questions: QUESTIONS })], asked: 'ask', questions: QUESTIONS })
  const ask = await askOf('s-perm')
  assert.deepEqual([ask.kind, ask.id, ask.questions.map(q => q.isMany)], ['question', 'ask', [false, true]])
  const few = await call('POST', '/v1/agents/s-perm/chat/answers', { id: 'ask', answers: [{ picks: [1], other: '' }] })
  assert.equal(few.status, 422)
  const r = await call('POST', '/v1/agents/s-perm/chat/answers', { id: 'ask', answers: [{ picks: [1], other: '' }, { picks: [0, 1], other: '' }] })
  assert.deepEqual(r.body, { isOk: true, message: '' })
  const done = await until('the answers', async () => (await items('s-perm')).find(i => i.answers?.some(Boolean)))
  assert.deepEqual(done.answers, ['Fake the clock', 'Checkout, Login'])
})

test('an answer of your own, alone and beside others', async () => {
  await asks({ id: 's-perm', job: 'job-perm', folder: 'api', status: 'waiting', entries: [uses('ask', 'AskUserQuestion', { questions: QUESTIONS })], asked: 'ask', questions: QUESTIONS })
  const r = await call('POST', '/v1/agents/s-perm/chat/answers', { id: 'ask', answers: [{ picks: [], other: 'Use a queue' }, { picks: [0], other: 'Refunds too' }] })
  assert.deepEqual(r.body, { isOk: true, message: '' })
  const done = await until('the answers', async () => (await items('s-perm')).find(i => i.answers?.some(Boolean)))
  assert.deepEqual(done.answers, ['Use a queue', 'Checkout, Refunds too'])
})

test('answers half given before are given again from the first question', async () => {
  await asks({ id: 's-perm', job: 'job-perm', folder: 'api', status: 'waiting', entries: [uses('ask', 'AskUserQuestion', { questions: QUESTIONS })], asked: 'ask', questions: QUESTIONS, at: 1 })
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/answers', { id: 'ask', answers: [{ picks: [2], other: '' }, { picks: [0], other: '' }] })).body.isOk, true)
  const done = await until('the answers', async () => (await items('s-perm')).find(i => i.answers?.some(Boolean)))
  assert.deepEqual(done.answers, ['Wait longer', 'Checkout'])
})

test('one question with several answers has no review step', async () => {
  await asks({ id: 's-perm', job: 'job-perm', folder: 'api', status: 'waiting', entries: [uses('ask', 'AskUserQuestion', { questions: QUESTIONS.slice(1) })], asked: 'ask', questions: QUESTIONS.slice(1) })
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/answers', { id: 'ask', answers: [{ picks: [0, 1], other: '' }] })).body.isOk, true)
  const done = await until('the answers', async () => (await items('s-perm')).find(i => i.answers?.some(Boolean)))
  assert.deepEqual(done.answers, ['Checkout, Login'])
})

test('several questions only the terminal shows are answered one by one, and sent after the last', async () => {
  await asks({ id: 's-perm', job: 'job-perm', folder: 'api', status: 'waiting', entries: [said('Go')], asked: 'ask', questions: QUESTIONS })
  const first = await askOf('s-perm')
  assert.equal(first.questions[0].question, QUESTIONS[0].question)
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/answers', { id: first.id, answers: [{ picks: [1], other: '' }] })).body.isOk, true)
  assert.equal((await stateOf('s-perm')).state, 'needs', 'nothing is sent yet')
  const second = await askOf('s-perm')
  assert.equal(second.questions[0].question, QUESTIONS[1].question)
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/answers', { id: second.id, answers: [{ picks: [1], other: '' }] })).body.isOk, true)
  await until('it to work on', async () => (await stateOf('s-perm')).state === 'working')
})

const LONG = [{ ...QUESTIONS[0], question: 'The retry test fails one time in ten. How should the retry wait?' }, QUESTIONS[1]]
const titled = { id: 's-perm', job: 'job-perm', folder: 'api', status: 'waiting', asked: 'ask', title: 'Fix the retry test' }
const terminalNow = () => JSON.parse(readFileSync(join(w.root, 'chat-job-perm.json'), 'utf8'))

test('questions on several lines, in a session with a title, are answered in one go and sent', async () => {
  await asks({ ...titled, entries: [uses('ask', 'AskUserQuestion', { questions: LONG })], questions: LONG })
  const ask = await askOf('s-perm')
  assert.deepEqual([ask.id, ask.questions.map(q => q.question)], ['ask', LONG.map(q => q.question)])
  const r = await call('POST', '/v1/agents/s-perm/chat/answers', { id: 'ask', answers: [{ picks: [1], other: '' }, { picks: [0], other: '' }] })
  assert.deepEqual(r.body, { isOk: true, message: '' })
  const done = await until('the answers', async () => (await items('s-perm')).find(i => i.answers?.some(Boolean)))
  assert.deepEqual(done.answers, ['Fake the clock', 'Checkout'])
})

test('answers given one by one are sent after the last, in a session with a title', async () => {
  await asks({ ...titled, entries: [said('Go')], questions: QUESTIONS, at: 1, given: [[1], []] })
  const last = await askOf('s-perm')
  assert.equal(last.questions[0].question, QUESTIONS[1].question)
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/answers', { id: last.id, answers: [{ picks: [1], other: '' }] })).body.isOk, true)
  await until('it to work on', async () => (await stateOf('s-perm')).state === 'working')
})

test('a last step that can’t be read is never said to be sent', async () => {
  await asks({ ...titled, entries: [said('Go')], questions: QUESTIONS, at: 1, given: [[1], []], isCut: true })
  const last = await askOf('s-perm')
  const r = await call('POST', '/v1/agents/s-perm/chat/answers', { id: last.id, answers: [{ picks: [1], other: '' }] })
  assert.equal(r.body.isOk, false)
  assert.equal(terminalNow().at, 2, 'the last step was reached')
  assert.equal((await stateOf('s-perm')).state, 'needs')
})

test('nothing is sent while an earlier question has no answer', async () => {
  await asks({ ...titled, entries: [said('Go')], questions: QUESTIONS, at: 1 })
  const last = await askOf('s-perm')
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/answers', { id: last.id, answers: [{ picks: [1], other: '' }] })).body.isOk, true)
  const { at, questions } = terminalNow()
  assert.deepEqual([at, questions.length], [2, 2])
  assert.equal((await stateOf('s-perm')).state, 'needs')
})

test('an option that starts with Submit is never taken for the last step', async () => {
  const choice = { question: 'What about the PR?', header: 'PR', multiSelect: false, options: [{ label: 'Submit the PR', description: '' }, { label: 'Wait', description: '' }] }
  await asks({ ...titled, entries: [said('Go')], questions: [QUESTIONS[0], choice], given: [[], [1]] })
  const first = await askOf('s-perm')
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/answers', { id: first.id, answers: [{ picks: [1], other: '' }] })).body.isOk, true)
  assert.deepEqual([terminalNow().at, terminalNow().given], [1, [[1], [1]]])
})

test('an answer is taken when the next question already holds your own words', async () => {
  await asks({ ...titled, entries: [said('Go')], questions: QUESTIONS, own: ['', 'Refunds too'] })
  const first = await askOf('s-perm')
  assert.deepEqual((await call('POST', '/v1/agents/s-perm/chat/answers', { id: first.id, answers: [{ picks: [1], other: '' }] })).body, { isOk: true, message: '' })
})

test('your own words left in the terminal are not said to be sent', async () => {
  await asks({ ...titled, entries: [uses('ask', 'AskUserQuestion', { questions: QUESTIONS.slice(0, 1) })], questions: QUESTIONS.slice(0, 1), isDeaf: true })
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/answers', { id: 'ask', answers: [{ picks: [], other: 'Use a queue' }] })).body.isOk, false)
})

test('a question only the terminal shows is answered as shown', async () => {
  await asks({ id: 's-perm', job: 'job-perm', folder: 'api', status: 'waiting', entries: [said('Go')], asked: 'ask', questions: QUESTIONS.slice(0, 1) })
  const ask = await askOf('s-perm')
  assert.deepEqual([ask.kind, ask.questions[0].question, ask.questions[0].options.length], ['question', QUESTIONS[0].question, 3])
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/answers', { id: 'shown-other', answers: [{ picks: [0], other: '' }] })).status, 409)
  assert.equal((await call('POST', '/v1/agents/s-perm/chat/answers', { id: ask.id, answers: [{ picks: [0], other: '' }] })).body.isOk, true)
  await until('it to work on', async () => (await stateOf('s-perm')).state === 'working')
})

test('the permission mode is switched in the terminal, and never while a menu is open', async () => {
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')], mode: 'auto' })
  const to = mode => call('POST', '/v1/agents/s-done/chat/mode', { mode })
  assert.deepEqual((await to('acceptEdits')).body, { isOk: true, message: '' })
  assert.equal((await chat('s-done')).body.mode, 'acceptEdits')
  assert.deepEqual((await to('auto')).body, { isOk: true, message: '' })
  assert.equal((await chat('s-done')).body.mode, 'auto')
  assert.equal((await to('plan')).status, 422)
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')] })
  const unread = (await to('default')).body
  assert.equal(unread.isOk, false)
  assert.match(unread.message, /doesn’t offer that mode/)
  await asks(perm({ mode: 'auto' }))
  const blocked = (await call('POST', '/v1/agents/s-perm/chat/mode', { mode: 'default' })).body
  assert.equal(blocked.isOk, false)
  assert.equal((await items('s-perm')).at(-1).state, 'running', 'nothing was pressed')
})

test('the model and effort are switched in the terminal, and never while it asks something', async () => {
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')], canSwitch: true })
  const to = wanted => call('POST', '/v1/agents/s-done/chat/model', wanted)
  assert.deepEqual((await to({ model: 'sonnet', effort: 'low' })).body, { isOk: true, message: '' })
  const page = (await chat('s-done')).body
  assert.deepEqual([page.model, page.effort], ['Sonnet 5.6', 'low'])
  assert.match((await to({ model: 'haiku' })).body.message, /doesn’t offer that model/)
  assert.equal((await to({ model: 'gpt' })).status, 422)
  assert.equal((await call('POST', '/v1/agents/s-stopped/chat/model', { effort: 'low' })).status, 409)
})

test('Stop presses Esc in a turn, and doesn’t touch an idle agent', async () => {
  chatIn(w, { id: 's-work', job: 'job-work', folder: 'web', status: 'busy', entries: parserTalk, isBusy: true })
  await until('it to work', async () => (await stateOf('s-work')).state === 'working')
  assert.equal((await call('POST', '/v1/agents/s-work/chat/stop')).body.isOk, true)
  await until('the interruption', async () => (await items('s-work')).some(i => i.kind === 'notice' && i.text === 'Interrupted'))
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')] })
  await until('it to be idle', async () => ['done', 'idle'].includes((await stateOf('s-done')).state))
  const attached = () => w.calls('claude-calls').filter(c => c.args[0] === 'attach' && c.args[1] === 'job-done').length
  const before = attached()
  assert.equal((await call('POST', '/v1/agents/s-done/chat/stop')).body.isOk, true)
  assert.equal(attached(), before)
})

const slow = more => ({ id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')], isSlow: true, ...more })
const yours = async () => (await items('s-done')).filter(i => i.kind === 'you').map(i => i.text)
const working = () => until('it to work', async () => (await stateOf('s-done')).state === 'working')

test('Stop before the first word of the answer hands the message back, and the next one goes out', async () => {
  chatIn(w, slow())
  const text = 'Fix the parser\n\nThen the tests'
  assert.equal((await call('POST', '/v1/agents/s-done/chat', { text, images: [{ n: 1, path: '/tmp/a.png' }] })).body.isOk, true)
  await until('the message', async () => (await yours()).length === 1)
  const { version } = (await chat('s-done')).body
  await working()
  const stopped = (await call('POST', '/v1/agents/s-done/chat/stop')).body
  assert.deepEqual(stopped, { isOk: true, message: '', unsent: { text, images: ['/tmp/a.png'] } })
  const now = (await chat('s-done', `?since=${version}`)).body
  assert.deepEqual([now.isWhole, now.items.map(i => i.kind)], [true, ['agent']])
  assert.deepEqual((await call('POST', '/v1/agents/s-done/chat', { text: 'Only the parser' })).body, { isOk: true, message: '', isTyped: false, isMenu: false })
  await until('the next message', async () => (await yours()).join() === 'Only the parser')
})

test('Stop leaves words you had in the terminal, and hands back nothing that was answered', async () => {
  chatIn(w, slow({ status: 'busy', entries: [said('Fix it'), reply('Looking.')], isBusy: true, typed: 'half a tho' }))
  await working()
  assert.deepEqual((await call('POST', '/v1/agents/s-done/chat/stop')).body, { isOk: true, message: '', unsent: null })
  assert.match((await call('POST', '/v1/agents/s-done/chat', { text: 'hello' })).body.message, /unsent text/)
  chatIn(w, slow({ status: 'busy', entries: [said('Fix it'), reply('Looking.')], unanswered: 'Fix it', isBusy: true }))
  await working()
  assert.deepEqual((await call('POST', '/v1/agents/s-done/chat/stop')).body, { isOk: true, message: '', unsent: null })
  assert.deepEqual(await yours(), ['Fix it'])
})

test('Stop never clears words that are not the message it stopped', async () => {
  chatIn(w, slow({ status: 'busy', entries: [said('Fix it')], unanswered: 'my own words', isBusy: true }))
  await working()
  assert.deepEqual((await call('POST', '/v1/agents/s-done/chat/stop')).body, { isOk: true, message: '', unsent: null })
  assert.match((await call('POST', '/v1/agents/s-done/chat', { text: 'hello' })).body.message, /unsent text/)
  assert.deepEqual(await yours(), ['Fix it'])
})

test('a long message handed back is cleared from the terminal whole', async () => {
  chatIn(w, slow())
  const text = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')
  assert.equal((await call('POST', '/v1/agents/s-done/chat', { text })).body.isOk, true)
  await working()
  assert.deepEqual((await call('POST', '/v1/agents/s-done/chat/stop')).body, { isOk: true, message: '', unsent: { text, images: [] } })
  assert.equal((await call('POST', '/v1/agents/s-done/chat', { text: 'hello' })).body.isOk, true)
})

test('a long message arrives whole, also with a ; where it is cut', async () => {
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')] })
  const text = `${'a'.repeat(1999)};${'b'.repeat(2500)}`
  assert.equal((await call('POST', '/v1/agents/s-done/chat', { text })).body.isOk, true)
  const sent = await until('the message', async () => (await items('s-done')).find(i => i.kind === 'you'))
  assert.equal(sent.text, text)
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
  assert.equal((await call('POST', '/v1/agents/s-stopped/chat/stop')).status, 409)
  assert.equal((await call('POST', '/v1/agents/s-stopped/chat/mode', { mode: 'auto' })).status, 409)
})

test('a usage limit auto-continue message is read from the terminal', async () => {
  const since = chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', status: 'idle', limit: '5:50pm', entries: [said('Go'), { type: 'assistant', timestamp: new Date().toISOString(), isApiErrorMessage: true, apiError: 'usage_limit_reached', message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 5:50pm (America/New_York)" }] } }] })
  await until('s-done to rest', async () => {
    const a = await stateOf('s-done')
    return a && a.state !== 'working' && a.state !== 'needs' && a.stateSince === since
  })
  assert.deepEqual((await call('GET', '/v1/agents/s-done/chat/limit')).body, { continuing: 'Continuing automatically at 5:50pm' })
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', status: 'idle', entries: [reply('Done.')] })
  assert.deepEqual((await call('GET', '/v1/agents/s-done/chat/limit')).body, { continuing: null })
})
